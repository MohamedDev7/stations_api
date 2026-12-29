const mysql = require("mysql2/promise");
const { dbConfig } = require("../connection");
const { FINANCIAL_DECIMAL_COLUMNS } = require("./decimalColumns");

const MASTER_TABLES = [
	"users",
	"permissions",
	"devices",
	"user_devices",
	"banks",
	"substances",
	"clients",
];

function parseArgs(argv) {
	let toYear = null;
	let fromYear = null;
	let dryRun = false;

	for (const arg of argv) {
		if (arg === "--dry-run") {
			dryRun = true;
		} else if (arg.startsWith("--year=")) {
			toYear = arg.slice("--year=".length).trim();
		} else if (arg.startsWith("--from=")) {
			fromYear = arg.slice("--from=".length).trim();
		} else if (!arg.startsWith("--") && !toYear) {
			toYear = arg.trim();
		}
	}

	if (!toYear || !/^\d{4}$/.test(toYear) || Number(toYear) < 2026) {
		console.error(
			"Usage: npm run init-year -- <toYear> [--from=<fromYear>] [--dry-run]",
		);
		console.error("Example: npm run init-year -- 2027 --dry-run");
		process.exit(1);
	}

	if (!fromYear) {
		fromYear = String(Number(toYear) - 1);
	}
	if (!/^\d{4}$/.test(fromYear)) {
		console.error(`Invalid --from year: ${fromYear}`);
		process.exit(1);
	}
	if (fromYear === toYear) {
		console.error("Source year and target year cannot be the same.");
		process.exit(1);
	}

	return { fromYear, toYear, dryRun };
}

async function databaseExists(conn, dbName) {
	const [rows] = await conn.query(
		"SELECT SCHEMA_NAME FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME = ?",
		[dbName],
	);
	return rows.length > 0;
}

async function main() {
	const { fromYear, toYear, dryRun } = parseArgs(process.argv.slice(2));
	const fromDb = `stations-${fromYear}`;
	const toDb = `stations-${toYear}`;
	const effectiveDate = `${fromYear}-12-31`;

	const conn = await mysql.createConnection({
		host: dbConfig.host,
		user: dbConfig.user,
		password: dbConfig.password,
		multipleStatements: false,
	});

	try {
		console.log("==================================================");
		console.log(
			`تهيئة قاعدة بيانات السنة الجديدة: ${toDb} (من ${fromDb})${dryRun ? " [DRY-RUN]" : ""}`,
		);
		console.log("==================================================");

		if (!(await databaseExists(conn, fromDb))) {
			throw new Error(`قاعدة البيانات المصدر غير موجودة: ${fromDb}`);
		}

		if (await databaseExists(conn, toDb)) {
			throw new Error(
				`قاعدة البيانات الهدف موجودة مسبقاً: ${toDb}. تم الإيقاف لحماية البيانات.`,
			);
		}

		const [tableRows] = await conn.query(
			`SELECT TABLE_NAME
			 FROM INFORMATION_SCHEMA.TABLES
			 WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'
			 ORDER BY TABLE_NAME`,
			[fromDb],
		);
		const tables = tableRows.map((r) => r.TABLE_NAME);

		const [existingColRows] = await conn.query(
			`SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT
			 FROM INFORMATION_SCHEMA.COLUMNS
			 WHERE TABLE_SCHEMA = ?`,
			[fromDb],
		);
		const colMap = new Map();
		for (const c of existingColRows) {
			colMap.set(`${c.TABLE_NAME}.${c.COLUMN_NAME}`, c);
		}

		const plannedDecimalAlters = [];
		const missingDecimalColumns = [];
		for (const def of FINANCIAL_DECIMAL_COLUMNS) {
			const meta = colMap.get(`${def.table}.${def.column}`);
			if (meta) {
				plannedDecimalAlters.push({ ...def, oldType: meta.COLUMN_TYPE });
			} else {
				missingDecimalColumns.push(`${def.table}.${def.column}`);
			}
		}

		const masterCounts = [];
		for (const tbl of MASTER_TABLES) {
			if (!tables.includes(tbl)) {
				masterCounts.push({ table: tbl, count: 0, missing: true });
				continue;
			}
			const [cntRows] = await conn.query(
				`SELECT COUNT(*) AS cnt FROM \`${fromDb}\`.\`${tbl}\``,
			);
			masterCounts.push({ table: tbl, count: cntRows[0].cnt, missing: false });
		}

		const [substances] = await conn.query(
			`SELECT id, name FROM \`${fromDb}\`.\`substances\` ORDER BY id`,
		);
		const initialPrices = [];
		for (const s of substances) {
			let [priceRows] = await conn.query(
				`SELECT price, prev_price, start_date, end_date, number
				 FROM \`${fromDb}\`.\`substance_price_movments\`
				 WHERE substance_id = ?
				   AND start_date <= ?
				   AND (end_date >= ? OR end_date IS NULL)
				 ORDER BY number DESC, id DESC
				 LIMIT 1`,
				[s.id, effectiveDate, effectiveDate],
			);
			let fallbackUsed = false;
			if (priceRows.length === 0) {
				[priceRows] = await conn.query(
					`SELECT price, prev_price, start_date, end_date, number
					 FROM \`${fromDb}\`.\`substance_price_movments\`
					 WHERE substance_id = ?
					 ORDER BY number DESC, id DESC
					 LIMIT 1`,
					[s.id],
				);
				fallbackUsed = true;
			}
			if (priceRows.length === 0) {
				throw new Error(
					`لا توجد تسعيرة مسجلة للمادة "${s.name}" (id=${s.id}) في ${fromDb}`,
				);
			}
			initialPrices.push({
				substance_id: s.id,
				name: s.name,
				price: priceRows[0].price,
				sourceStartDate: priceRows[0].start_date,
				fallbackUsed,
			});
		}

		console.log(`\n[1] الجداول المراد استنساخ هيكلها: ${tables.length} جدول`);
		console.log(
			`[2] الحقول المالية المراد تحويلها إلى DECIMAL(18,2): ${plannedDecimalAlters.length} عمود`,
		);
		for (const item of plannedDecimalAlters) {
			console.log(
				`    - ${item.table}.${item.column}: ${item.oldType} -> DECIMAL(18,2) (${item.nullable ? "NULL" : "NOT NULL"}${item.defaultValue !== null ? ` DEFAULT ${item.defaultValue}` : ""})`,
			);
		}
		if (missingDecimalColumns.length > 0) {
			console.log(
				`    [تحذير] أعمدة غير موجودة في المصدر وتم تخطيها: ${missingDecimalColumns.join(", ")}`,
			);
		}

		console.log("\n[3] الجداول المرجعية المراد نسخها بنفس الـ IDs:");
		for (const m of masterCounts) {
			console.log(
				`    - ${m.table}: ${m.missing ? "غير موجود" : `${m.count} سجل`}`,
			);
		}
		console.log(
			"    (ملاحظة: جدول employees يُرحَّل لكل محطة عبر transfer-station بسبب ارتباط FK بـ stations.id)",
		);

		console.log(`\n[4] التسعيرات الأولية للسنة ${toYear} (بتاريخ بدء ${effectiveDate}):`);
		for (const p of initialPrices) {
			console.log(
				`    - [${p.substance_id}] ${p.name}: ${p.price}${p.fallbackUsed ? " (fallback: آخر تسعيرة مسجلة)" : ""}`,
			);
		}

		if (dryRun) {
			console.log("\n==================================================");
			console.log("DRY RUN COMPLETE — لم يتم تعديل قاعدة البيانات");
			console.log("==================================================");
			return;
		}

		// Live execution
		console.log(`\nجاري إنشاء قاعدة البيانات ${toDb}...`);
		await conn.query(
			`CREATE DATABASE \`${toDb}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
		);
		await conn.query(`USE \`${toDb}\``);
		await conn.query("SET FOREIGN_KEY_CHECKS = 0");

		for (const tbl of tables) {
			const [createRows] = await conn.query(
				`SHOW CREATE TABLE \`${fromDb}\`.\`${tbl}\``,
			);
			const ddl = createRows[0]["Create Table"].replace(
				/\s+AUTO_INCREMENT=\d+/gi,
				"",
			);
			await conn.query(ddl);
		}
		console.log(`✓ تم إنشاء هيكل ${tables.length} جدول`);

		for (const item of plannedDecimalAlters) {
			const nullSql = item.nullable ? "NULL" : "NOT NULL";
			const defaultSql =
				item.defaultValue !== null ? ` DEFAULT ${item.defaultValue}` : "";
			await conn.query(
				`ALTER TABLE \`${toDb}\`.\`${item.table}\` MODIFY COLUMN \`${item.column}\` DECIMAL(18,2) ${nullSql}${defaultSql}`,
			);
		}
		console.log(
			`✓ تم تحويل ${plannedDecimalAlters.length} عمود مالي إلى DECIMAL(18,2)`,
		);

		for (const m of masterCounts) {
			if (m.missing) continue;
			await conn.query(
				`INSERT INTO \`${toDb}\`.\`${m.table}\` SELECT * FROM \`${fromDb}\`.\`${m.table}\``,
			);
		}
		console.log("✓ تم نسخ البيانات المرجعية بنفس المعرفات");

		for (const p of initialPrices) {
			await conn.query(
				`INSERT INTO \`${toDb}\`.\`substance_price_movments\`
				 (substance_id, number, price, prev_price, start_date, end_date, type, name, createdAt, updatedAt)
				 VALUES (?, 0, ?, ?, ?, '2100-12-31', 'تسعيرة اولية', ?, NOW(), NOW())`,
				[p.substance_id, p.price, p.price, effectiveDate, p.name],
			);
		}
		console.log(`✓ تم إدراج ${initialPrices.length} تسعيرة أولية`);

		await conn.query("SET FOREIGN_KEY_CHECKS = 1");

		// Post-creation verification
		const [verifyCols] = await conn.query(
			`SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE
			 FROM INFORMATION_SCHEMA.COLUMNS
			 WHERE TABLE_SCHEMA = ? AND DATA_TYPE = 'decimal'
			 ORDER BY TABLE_NAME, COLUMN_NAME`,
			[toDb],
		);
		console.log(
			`\n✓ التحقق: عدد الأعمدة من نوع DECIMAL في ${toDb}: ${verifyCols.length}`,
		);
		for (const m of masterCounts) {
			if (m.missing) continue;
			const [cntRows] = await conn.query(
				`SELECT COUNT(*) AS cnt FROM \`${toDb}\`.\`${m.table}\``,
			);
			if (cntRows[0].cnt !== m.count) {
				throw new Error(
					`عدم تطابق عدد السجلات في ${m.table}: المصدر=${m.count}, الهدف=${cntRows[0].cnt}`,
				);
			}
		}

		console.log("\n==================================================");
		console.log(`تمت تهيئة ${toDb} بنجاح!`);
		console.log("الخطوات التالية:");
		console.log(
			`  1. معاينة ترحيل محطة: npm run transfer-station -- <stationNumber> --from=${fromYear} --to=${toYear} --dry-run`,
		);
		console.log(
			`  2. تنفيذ ترحيل محطة:  npm run transfer-station -- <stationNumber> --from=${fromYear} --to=${toYear}`,
		);
		console.log("==================================================");
	} finally {
		await conn.end();
	}
}

main().catch((err) => {
	console.error(`\n[خطأ] ${err.message}`);
	process.exit(1);
});
