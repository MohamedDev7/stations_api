const mysql = require("mysql2/promise");
const { dbConfig } = require("../connection");

function parseArgs(argv) {
	let stationNumber = null;
	let fromYear = "2026";
	let toYear = null;
	let dryRun = false;

	for (const arg of argv) {
		if (arg === "--dry-run") {
			dryRun = true;
		} else if (arg.startsWith("--station=")) {
			stationNumber = arg.slice("--station=".length).trim();
		} else if (arg.startsWith("--from=")) {
			fromYear = arg.slice("--from=".length).trim();
		} else if (arg.startsWith("--to=")) {
			toYear = arg.slice("--to=".length).trim();
		} else if (!arg.startsWith("--") && stationNumber === null) {
			stationNumber = arg.trim();
		}
	}

	if (!stationNumber || !/^\d+$/.test(stationNumber)) {
		console.error(
			"Usage: npm run transfer-station -- <stationNumber> [--from=2026] [--to=2027] [--dry-run]",
		);
		console.error("Example: npm run transfer-station -- 5 --dry-run");
		process.exit(1);
	}

	if (!/^\d{4}$/.test(fromYear)) {
		console.error(`Invalid --from year: ${fromYear}`);
		process.exit(1);
	}
	if (!toYear) {
		toYear = String(Number(fromYear) + 1);
	}
	if (!/^\d{4}$/.test(toYear)) {
		console.error(`Invalid --to year: ${toYear}`);
		process.exit(1);
	}
	if (fromYear === toYear) {
		console.error("Source year and target year cannot be the same.");
		process.exit(1);
	}

	return {
		stationNumber: Number(stationNumber),
		fromYear,
		toYear,
		dryRun,
	};
}

async function databaseExists(conn, dbName) {
	const [rows] = await conn.query(
		"SELECT SCHEMA_NAME FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME = ?",
		[dbName],
	);
	return rows.length > 0;
}

async function getActivePriceMap(conn, dbName, effectiveDate) {
	const [substances] = await conn.query(
		`SELECT id, name FROM \`${dbName}\`.\`substances\``,
	);
	const priceMap = new Map();
	for (const s of substances) {
		let [rows] = await conn.query(
			`SELECT price
			 FROM \`${dbName}\`.\`substance_price_movments\`
			 WHERE substance_id = ?
			   AND start_date <= ?
			   AND (end_date >= ? OR end_date IS NULL)
			 ORDER BY number DESC, id DESC
			 LIMIT 1`,
			[s.id, effectiveDate, effectiveDate],
		);
		if (rows.length === 0) {
			[rows] = await conn.query(
				`SELECT price
				 FROM \`${dbName}\`.\`substance_price_movments\`
				 WHERE substance_id = ?
				 ORDER BY number DESC, id DESC
				 LIMIT 1`,
				[s.id],
			);
		}
		if (rows.length > 0) {
			priceMap.set(Number(s.id), Number(rows[0].price));
		}
	}
	return priceMap;
}

async function main() {
	const { stationNumber, fromYear, toYear, dryRun } = parseArgs(
		process.argv.slice(2),
	);
	const fromDb = `stations-${fromYear}`;
	const toDb = `stations-${toYear}`;
	const openingMovmentDate = `${fromYear}-12-31`;
	const openingStartDate = `${toYear}-01-01`;
	const openingMovmentNumber = `${String(stationNumber).padStart(2, "0")}${String(toYear).slice(-2)}000`;

	const conn = await mysql.createConnection({
		host: dbConfig.host,
		user: dbConfig.user,
		password: dbConfig.password,
	});

	let inTransaction = false;

	try {
		console.log("==================================================");
		console.log(
			`ترحيل المحطة رقم ${stationNumber}: من ${fromDb} إلى ${toDb}${dryRun ? " [DRY-RUN]" : ""}`,
		);
		console.log("==================================================");

		if (!(await databaseExists(conn, fromDb))) {
			throw new Error(`قاعدة البيانات المصدر غير موجودة: ${fromDb}`);
		}

		const targetDbExists = await databaseExists(conn, toDb);
		if (!targetDbExists) {
			if (!dryRun) {
				throw new Error(
					`قاعدة البيانات الهدف غير موجودة: ${toDb}. شغّل أولاً: npm run init-year -- ${toYear}`,
				);
			}
			console.log(
				`\n[تحذير] قاعدة البيانات ${toDb} غير موجودة بعد — سيتم استخدام تسعيرات ${fromDb} للمعاينة فقط.`,
			);
		}

		// 1. Find station by number in source DB
		const [stationRows] = await conn.query(
			`SELECT * FROM \`${fromDb}\`.\`stations\` WHERE number = ? LIMIT 1`,
			[stationNumber],
		);
		if (stationRows.length === 0) {
			const [allStations] = await conn.query(
				`SELECT number, name FROM \`${fromDb}\`.\`stations\` ORDER BY number`,
			);
			const list = allStations
				.map((s) => `${s.number} (${s.name.trim()})`)
				.join(", ");
			throw new Error(
				`المحطة رقم ${stationNumber} غير موجودة في ${fromDb}.\nالأرقام المتاحة: ${list}`,
			);
		}
		const station = stationRows[0];

		// 2. Check if already transferred to target DB
		let alreadyExistsInTarget = false;
		if (targetDbExists) {
			const [existingTarget] = await conn.query(
				`SELECT id, number, name FROM \`${toDb}\`.\`stations\` WHERE number = ? OR id = ? LIMIT 1`,
				[station.number, station.id],
			);
			if (existingTarget.length > 0) {
				alreadyExistsInTarget = true;
				const ex = existingTarget[0];
				if (!dryRun) {
					throw new Error(
						`المحطة رقم ${station.number} مُرحَّلة مسبقاً في ${toDb} (id=${ex.id}, number=${ex.number}, name=${ex.name.trim()})`,
					);
				}
				console.log(
					`\n[ملاحظة DRY-RUN] المحطة موجودة مسبقاً في ${toDb}: id=${ex.id}, number=${ex.number}, name=${ex.name.trim()}`,
				);
			}
		}

		// 3. Find latest annual stocktaking for this station
		const [stocktakingRows] = await conn.query(
			`SELECT * FROM \`${fromDb}\`.\`annual_stocktakings\`
			 WHERE station_id = ?
			 ORDER BY id DESC
			 LIMIT 1`,
			[station.id],
		);
		if (stocktakingRows.length === 0) {
			throw new Error(
				`لا يوجد جرد سنوي معتمد للمحطة رقم ${stationNumber} (${station.name.trim()}) في سنة ${fromYear}.`,
			);
		}
		const annualStocktaking = stocktakingRows[0];

		// 4. Fetch closing movement and last shift
		const [movmentRows] = await conn.query(
			`SELECT * FROM \`${fromDb}\`.\`movments\` WHERE id = ? LIMIT 1`,
			[annualStocktaking.last_movment_id],
		);
		if (movmentRows.length === 0) {
			throw new Error(
				`الحركة الختامية (id=${annualStocktaking.last_movment_id}) المرتبطة بالجرد السنوي غير موجودة.`,
			);
		}
		const closingMovment = movmentRows[0];
		if (closingMovment.state !== "approved") {
			throw new Error(
				`الحركة الختامية (id=${closingMovment.id}, date=${closingMovment.date}) ليست معتمدة (state=${closingMovment.state}).`,
			);
		}

		const [closingShiftRows] = await conn.query(
			`SELECT * FROM \`${fromDb}\`.\`movments_shifts\`
			 WHERE movment_id = ? AND number = ?
			 ORDER BY id DESC
			 LIMIT 1`,
			[closingMovment.id, closingMovment.shifts],
		);
		if (closingShiftRows.length === 0) {
			throw new Error(
				`الوردية الأخيرة للحركة الختامية (movment_id=${closingMovment.id}, shift=${closingMovment.shifts}) غير موجودة.`,
			);
		}
		const closingShift = closingShiftRows[0];

		// 5. Fetch station metadata & config
		const [shifts] = await conn.query(
			`SELECT * FROM \`${fromDb}\`.\`shifts\` WHERE station_id = ? ORDER BY number`,
			[station.id],
		);
		const [userStations] = await conn.query(
			`SELECT * FROM \`${fromDb}\`.\`user_stations\` WHERE station_id = ?`,
			[station.id],
		);
		const [clientStations] = await conn.query(
			`SELECT * FROM \`${fromDb}\`.\`client_stations\` WHERE station_id = ?`,
			[station.id],
		);
		const [employees] = await conn.query(
			`SELECT * FROM \`${fromDb}\`.\`employees\` WHERE station_id = ? ORDER BY id`,
			[station.id],
		);
		const [tanks] = await conn.query(
			`SELECT t.*, s.name AS substance_name
			 FROM \`${fromDb}\`.\`tanks\` t
			 LEFT JOIN \`${fromDb}\`.\`substances\` s ON s.id = t.substance_id
			 WHERE t.station_id = ?
			 ORDER BY t.number, t.id`,
			[station.id],
		);
		const [dispensers] = await conn.query(
			`SELECT * FROM \`${fromDb}\`.\`dispensers\` WHERE station_id = ? ORDER BY number, id`,
			[station.id],
		);
		const [stores] = await conn.query(
			`SELECT st.*, s.name AS substance_name
			 FROM \`${fromDb}\`.\`stores\` st
			 LEFT JOIN \`${fromDb}\`.\`substances\` s ON s.id = st.substance_id
			 WHERE st.station_id = ?
			 ORDER BY st.id`,
			[station.id],
		);

		if (shifts.length === 0) {
			throw new Error(`لا توجد ورديات (shifts) معرفة للمحطة رقم ${stationNumber}.`);
		}

		// Filter user_stations and client_stations against target DB if it exists
		let filteredUserStations = userStations;
		let filteredClientStations = clientStations;
		if (targetDbExists) {
			const [targetUsers] = await conn.query(
				`SELECT id FROM \`${toDb}\`.\`users\``,
			);
			const userIdSet = new Set(targetUsers.map((u) => Number(u.id)));
			filteredUserStations = userStations.filter((us) =>
				userIdSet.has(Number(us.user_id)),
			);

			const [targetClients] = await conn.query(
				`SELECT id FROM \`${toDb}\`.\`clients\``,
			);
			const clientIdSet = new Set(targetClients.map((c) => Number(c.id)));
			filteredClientStations = clientStations.filter((cs) =>
				clientIdSet.has(Number(cs.client_id)),
			);
		}

		// 6. Fetch closing movements & annual stocktaking details
		const [storesMovments] = await conn.query(
			`SELECT * FROM \`${fromDb}\`.\`stores_movments\`
			 WHERE movment_id = ? AND shift_id = ?`,
			[closingMovment.id, closingShift.id],
		);
		const [dispensersMovments] = await conn.query(
			`SELECT * FROM \`${fromDb}\`.\`dispensers_movments\`
			 WHERE movment_id = ? AND shift_id = ?`,
			[closingMovment.id, closingShift.id],
		);
		const [wheelRows] = await conn.query(
			`SELECT wc.*
			 FROM \`${fromDb}\`.\`dispensers_wheel_counter_movments\` wc
			 INNER JOIN (
			   SELECT dispenser_id, MAX(id) AS max_id
			   FROM \`${fromDb}\`.\`dispensers_wheel_counter_movments\`
			   WHERE station_id = ?
			   GROUP BY dispenser_id
			 ) latest ON latest.max_id = wc.id`,
			[station.id],
		);
		const [surplusDeficits] = await conn.query(
			`SELECT * FROM \`${fromDb}\`.\`annual_stocktaking_surplus_deficits\`
			 WHERE annual_stocktaking_id = ?`,
			[annualStocktaking.id],
		);
		const [stocktakingTanks] = await conn.query(
			`SELECT ast.*, t.substance_id, t.number AS tank_number
			 FROM \`${fromDb}\`.\`annual_stocktaking_tanks\` ast
			 LEFT JOIN \`${fromDb}\`.\`tanks\` t ON t.id = ast.tank_id
			 WHERE ast.annual_stocktaking_id = ?`,
			[annualStocktaking.id],
		);

		const priceSourceDb = targetDbExists ? toDb : fromDb;
		const priceMap = await getActivePriceMap(
			conn,
			priceSourceDb,
			openingMovmentDate,
		);

		const storeMovmentMap = new Map();
		for (const sm of storesMovments) {
			storeMovmentMap.set(Number(sm.store_id), sm);
		}
		const dispenserMovmentMap = new Map();
		for (const dm of dispensersMovments) {
			dispenserMovmentMap.set(Number(dm.dispenser_id), dm);
		}
		const wheelMap = new Map();
		for (const wc of wheelRows) {
			wheelMap.set(Number(wc.dispenser_id), wc);
		}

		// Determine which single cash store per substance receives annual stocktaking surplus/deficit
		const adjustmentTargetStoreBySubstance = new Map();
		for (const sd of surplusDeficits) {
			const subId = Number(sd.substance_id);
			const cashStores = stores.filter(
				(st) => Number(st.substance_id) === subId && st.type === "نقدي",
			);
			const activeCash = cashStores.find((st) => Number(st.is_active) === 1);
			const targetStore = activeCash || cashStores[0];
			if (targetStore) {
				adjustmentTargetStoreBySubstance.set(subId, Number(targetStore.id));
			}
		}

		const sdBySubstance = new Map();
		for (const sd of surplusDeficits) {
			const subId = Number(sd.substance_id);
			const prev = sdBySubstance.get(subId) || { surplus: 0, deficit: 0 };
			sdBySubstance.set(subId, {
				surplus: prev.surplus + Number(sd.surplus || 0),
				deficit: prev.deficit + Number(sd.deficit || 0),
			});
		}

		// 7. Compute per-store opening stock
		const computedStores = stores.map((st) => {
			const sm = storeMovmentMap.get(Number(st.id));
			const bookValue = Number(sm?.curr_value ?? 0);
			const subId = Number(st.substance_id);
			const isAdjustmentTarget =
				adjustmentTargetStoreBySubstance.get(subId) === Number(st.id);
			const sd = isAdjustmentTarget
				? sdBySubstance.get(subId) || { surplus: 0, deficit: 0 }
				: { surplus: 0, deficit: 0 };
			const openingStock = bookValue + sd.surplus - sd.deficit;
			const price = priceMap.get(subId);
			if (price === undefined) {
				throw new Error(
					`لا توجد تسعيرة فعالة للمادة "${st.substance_name}" (id=${subId}) في ${priceSourceDb}.`,
				);
			}
			return {
				...st,
				bookValue,
				surplus: sd.surplus,
				deficit: sd.deficit,
				openingStock,
				price,
			};
		});

		const negativeStores = computedStores.filter((st) => st.openingStock < 0);
		if (negativeStores.length > 0) {
			const details = negativeStores
				.map(
					(s) =>
						`${s.name} (${s.type} - ${s.substance_name}): ${s.bookValue} + ${s.surplus} - ${s.deficit} = ${s.openingStock}`,
				)
				.join("\n");
			throw new Error(
				`يوجد رصيد افتتاحي سالب بعد تطبيق العجز/الفائض:\n${details}`,
			);
		}

		// 8. Compute per-dispenser closing counters
		const tankById = new Map(tanks.map((t) => [Number(t.id), t]));
		const computedDispensers = dispensers.map((d) => {
			const dm = dispenserMovmentMap.get(Number(d.id));
			const wc = wheelMap.get(Number(d.id));
			const tank = tankById.get(Number(d.tank_id));
			const price = tank ? priceMap.get(Number(tank.substance_id)) : undefined;
			if (price === undefined) {
				throw new Error(
					`لا توجد تسعيرة للخزان (tank_id=${d.tank_id}) المرتبط بالطرمبة رقم ${d.number}.`,
				);
			}
			return {
				...d,
				closing_A: dm ? Number(dm.curr_A) : Number(d.A),
				closing_B: dm ? Number(dm.curr_B) : Number(d.B),
				wheel_A: wc ? Number(wc.curr_A) : Number(d.wheel_counter_A),
				wheel_B: wc ? Number(wc.curr_B) : Number(d.wheel_counter_B),
				price,
				substance_name: tank?.substance_name || "-",
			};
		});

		// 9. Cross-check physical tanks vs opening store stock per substance
		const substanceIds = [
			...new Set(computedStores.map((st) => Number(st.substance_id))),
		];
		const tankChecks = substanceIds.map((subId) => {
			const subName =
				computedStores.find((st) => Number(st.substance_id) === subId)
					?.substance_name || String(subId);
			const totalOpeningAll = computedStores
				.filter((st) => Number(st.substance_id) === subId)
				.reduce((acc, st) => acc + st.openingStock, 0);
			const totalOpeningCash = computedStores
				.filter(
					(st) => Number(st.substance_id) === subId && st.type === "نقدي",
				)
				.reduce((acc, st) => acc + st.openingStock, 0);
			const totalPhysical = stocktakingTanks
				.filter((t) => Number(t.substance_id) === subId)
				.reduce((acc, t) => acc + Number(t.height_in_liter || 0), 0);
			return {
				subId,
				subName,
				totalOpeningAll,
				totalOpeningCash,
				totalPhysical,
				diffAll: +(totalPhysical - totalOpeningAll).toFixed(2),
				diffCash: +(totalPhysical - totalOpeningCash).toFixed(2),
			};
		});

		// 10. Check unsettled credit sales warning (NOT transferred)
		const [unsettledRows] = await conn.query(
			`SELECT COUNT(*) AS cnt, COALESCE(SUM(amount * price), 0) AS total_value
			 FROM \`${fromDb}\`.\`credit_sales\`
			 WHERE station_id = ? AND (isSettled = 0 OR isSettled IS NULL)`,
			[station.id],
		);
		const unsettledCount = Number(unsettledRows[0]?.cnt || 0);
		const unsettledValue = Number(unsettledRows[0]?.total_value || 0);

		// Print preview report
		console.log("\n--- بيانات المحطة والجرد ---");
		console.log(`المحطة: #${station.number} (id=${station.id}) - ${station.name.trim()}`);
		console.log(`المحافظة: ${station.province} | المشرف: ${station.supervisor}`);
		console.log(
			`الجرد السنوي: id=${annualStocktaking.id} | رقم الأمر: ${annualStocktaking.number} | التاريخ: ${annualStocktaking.date}`,
		);
		console.log(
			`الحركة الختامية: id=${closingMovment.id} | الرقم: ${closingMovment.number} | التاريخ: ${closingMovment.date} | الوردية الأخيرة: ${closingShift.number}`,
		);
		console.log(
			`الحركة الافتتاحية في ${toYear}: الرقم=${openingMovmentNumber} | التاريخ=${openingMovmentDate} | تاريخ البدء=${openingStartDate}`,
		);
		console.log(
			`الورديات: ${shifts.length} | الخزانات: ${tanks.length} | الطرمبات: ${dispensers.length} | المخازن: ${stores.length}`,
		);
		console.log(
			`الربط: مستخدمين=${filteredUserStations.length}/${userStations.length} | عملاء=${filteredClientStations.length}/${clientStations.length} | موظفين=${employees.length}`,
		);

		console.log("\n--- العدادات الختامية للطرمبات ---");
		console.table(
			computedDispensers.map((d) => ({
				number: d.number,
				substance: d.substance_name,
				active: d.is_active,
				closing_A: d.closing_A,
				closing_B: d.closing_B,
				wheel_A: d.wheel_A,
				wheel_B: d.wheel_B,
				price: d.price,
			})),
		);

		console.log("\n--- أرصدة المخازن الافتتاحية (بعد العجز/الفائض) ---");
		console.table(
			computedStores.map((st) => ({
				id: st.id,
				name: st.name,
				type: st.type,
				substance: st.substance_name,
				active: st.is_active,
				book: st.bookValue,
				surplus: st.surplus,
				deficit: st.deficit,
				opening: st.openingStock,
				price: st.price,
			})),
		);

		console.log("\n--- مقارنة الأرصدة الافتتاحية مع جرد الخزانات الفعلي ---");
		console.table(tankChecks);

		if (unsettledCount > 0) {
			console.log(
				`\n[تحذير محاسبي] توجد ${unsettledCount} عملية مبيعات آجلة غير مسددة في ${fromDb} بإجمالي ${unsettledValue.toLocaleString("en")} ريال.`,
			);
			console.log(
				`               لن تُرحَّل إلى ${toDb} — يجب تسجيل سدادها وتوريدها داخل سنة ${fromYear} فقط.`,
			);
		} else {
			console.log(`\n✓ لا توجد مبيعات آجلة غير مسددة لهذه المحطة في ${fromDb}.`);
		}

		if (dryRun) {
			console.log("\n==================================================");
			if (alreadyExistsInTarget) {
				console.log(
					`DRY RUN COMPLETE (المحطة موجودة مسبقاً في ${toDb}) — لم يتم تعديل قاعدة البيانات`,
				);
			} else {
				console.log("DRY RUN COMPLETE — لم يتم تعديل قاعدة البيانات");
			}
			console.log("==================================================");
			return;
		}

		// Live execution inside a single transaction on target DB
		await conn.query(`USE \`${toDb}\``);
		await conn.beginTransaction();
		inTransaction = true;

		// 1. Insert station preserving ID
		await conn.query(
			`INSERT INTO \`stations\` (id, name, shifts, number, province, start_date, supervisor, createdAt, updatedAt)
			 VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
			[
				station.id,
				station.name,
				shifts.length,
				station.number,
				station.province,
				openingStartDate,
				station.supervisor,
			],
		);

		// 2. Insert shifts
		for (const sh of shifts) {
			await conn.query(
				`INSERT INTO \`shifts\` (number, start, end, station_id, createdAt, updatedAt)
				 VALUES (?, ?, ?, ?, NOW(), NOW())`,
				[sh.number, sh.start, sh.end, station.id],
			);
		}

		// 3. Insert user_stations
		for (const us of filteredUserStations) {
			await conn.query(
				`INSERT INTO \`user_stations\` (user_id, station_id) VALUES (?, ?)`,
				[us.user_id, station.id],
			);
		}

		// 4. Insert client_stations
		for (const cs of filteredClientStations) {
			await conn.query(
				`INSERT INTO \`client_stations\` (station_id, client_id, allow_credit, createdAt, updatedAt)
				 VALUES (?, ?, ?, NOW(), NOW())`,
				[station.id, cs.client_id, cs.allow_credit],
			);
		}

		// 5. Insert employees
		for (const emp of employees) {
			await conn.query(
				`INSERT INTO \`employees\` (name, station_id, createdAt, updatedAt)
				 VALUES (?, ?, NOW(), NOW())`,
				[emp.name, station.id],
			);
		}

		// 6. Insert tanks & record ID map
		const tankIdMap = new Map();
		for (const t of tanks) {
			const [res] = await conn.query(
				`INSERT INTO \`tanks\` (number, capacity, dead_amount, substance_id, station_id, createdAt, updatedAt)
				 VALUES (?, ?, ?, ?, ?, NOW(), NOW())`,
				[t.number, t.capacity, t.dead_amount, t.substance_id, station.id],
			);
			tankIdMap.set(Number(t.id), res.insertId);
		}

		// 7. Insert dispensers with closing readings & record ID map
		const dispenserIdMap = new Map();
		for (const d of computedDispensers) {
			const newTankId = tankIdMap.get(Number(d.tank_id));
			const [res] = await conn.query(
				`INSERT INTO \`dispensers\` (number, A, B, tank_id, station_id, wheel_counter_A, wheel_counter_B, is_active, createdAt, updatedAt)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
				[
					d.number,
					d.closing_A,
					d.closing_B,
					newTankId,
					station.id,
					d.wheel_A,
					d.wheel_B,
					d.is_active,
				],
			);
			dispenserIdMap.set(Number(d.id), res.insertId);
		}

		// 8. Insert stores & record ID map
		const storeIdMap = new Map();
		for (const st of computedStores) {
			const [res] = await conn.query(
				`INSERT INTO \`stores\` (name, type, station_id, substance_id, client_id, is_active, createdAt, updatedAt)
				 VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW())`,
				[
					st.name,
					st.type,
					station.id,
					st.substance_id,
					st.client_id ?? null,
					st.is_active ?? 1,
				],
			);
			storeIdMap.set(Number(st.id), res.insertId);
		}

		// 9. Insert opening movement
		const [movRes] = await conn.query(
			`INSERT INTO \`movments\` (station_id, date, number, state, shifts, has_stocktaking, createdAt, updatedAt)
			 VALUES (?, ?, ?, 'approved', ?, 0, NOW(), NOW())`,
			[station.id, openingMovmentDate, openingMovmentNumber, shifts.length],
		);
		const openingMovmentId = movRes.insertId;

		// 10. Insert opening movments_shifts (highest shift)
		const highestShift = shifts.reduce((max, sh) =>
			Number(sh.number) > Number(max.number) ? sh : max,
		);
		const [msRes] = await conn.query(
			`INSERT INTO \`movments_shifts\` (station_id, movment_id, number, start, end, state, createdAt, updatedAt)
			 VALUES (?, ?, ?, ?, ?, 'saved', NOW(), NOW())`,
			[
				station.id,
				openingMovmentId,
				highestShift.number,
				highestShift.start,
				highestShift.end,
			],
		);
		const openingShiftId = msRes.insertId;

		// 11. Insert tanks_movments
		for (const t of tanks) {
			const newTankId = tankIdMap.get(Number(t.id));
			const price = priceMap.get(Number(t.substance_id));
			await conn.query(
				`INSERT INTO \`tanks_movments\` (prev_value, curr_value, tank_id, movment_id, price, createdAt, updatedAt)
				 VALUES (0, 0, ?, ?, ?, NOW(), NOW())`,
				[newTankId, openingMovmentId, price],
			);
		}

		// 12. Insert dispensers_movments
		for (const d of computedDispensers) {
			const newTankId = tankIdMap.get(Number(d.tank_id));
			const newDispenserId = dispenserIdMap.get(Number(d.id));
			await conn.query(
				`INSERT INTO \`dispensers_movments\`
				 (prev_A, prev_B, curr_A, curr_B, dispenser_id, tank_id, shift_id, movment_id, station_id, price, is_active, employee_id, state, createdAt, updatedAt)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NOW(), NOW())`,
				[
					d.closing_A,
					d.closing_B,
					d.closing_A,
					d.closing_B,
					newDispenserId,
					newTankId,
					openingShiftId,
					openingMovmentId,
					station.id,
					d.price,
					d.is_active,
				],
			);
		}

		// 13. Insert initial incomes & 14. Insert stores_movments
		for (const st of computedStores) {
			const newStoreId = storeIdMap.get(Number(st.id));
			await conn.query(
				`INSERT INTO \`incomes\`
				 (amount, station_id, store_id, employee_id, truck_number, truck_driver, tank_id, shift_id, movment_id, type, price, doc_number, doc_amount, \`from\`, state, createdAt, updatedAt)
				 VALUES (?, ?, ?, NULL, '1', 'رصيد افتتاحي', NULL, ?, ?, 'initial', ?, '0', ?, '', 'approved', NOW(), NOW())`,
				[
					st.openingStock,
					station.id,
					newStoreId,
					openingShiftId,
					openingMovmentId,
					st.price,
					st.openingStock,
				],
			);
			await conn.query(
				`INSERT INTO \`stores_movments\`
				 (prev_value, curr_value, store_id, date, shift_id, movment_id, station_id, price, state, deficit, createdAt, updatedAt)
				 VALUES (0, ?, ?, ?, ?, ?, ?, ?, NULL, 0, NOW(), NOW())`,
				[
					st.openingStock,
					newStoreId,
					openingStartDate,
					openingShiftId,
					openingMovmentId,
					station.id,
					st.price,
				],
			);
		}

		await conn.commit();
		inTransaction = false;

		console.log("\n==================================================");
		console.log(
			`✓ تم ترحيل المحطة رقم ${station.number} (${station.name.trim()}) إلى ${toDb} بنجاح!`,
		);
		console.log(
			`  - رقم الحركة الافتتاحية: ${openingMovmentNumber} (id=${openingMovmentId})`,
		);
		console.log(
			`  - عدد الخزانات: ${tanks.length} | الطرمبات: ${dispensers.length} | المخازن: ${stores.length}`,
		);
		console.log("==================================================");
	} catch (err) {
		if (inTransaction) {
			await conn.rollback();
			console.error("تم التراجع عن المعاملة (ROLLBACK).");
		}
		throw err;
	} finally {
		await conn.end();
	}
}

main().catch((err) => {
	console.error(`\n[خطأ] ${err.message}`);
	process.exit(1);
});
