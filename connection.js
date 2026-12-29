const { Sequelize } = require("sequelize");
require("mysql2");

const DB_USER = "dbmasteruser";
const DB_PASSWORD = "_lghZJ6|;PqTTnYe]u#:.lGd8T[s[g+3";
const DB_HOST =
	"ls-1ada03ee45cdd8a0ed9baeb1c069264a5f10460b.corwca8u2qpj.us-east-1.rds.amazonaws.com";

const AVAILABLE_YEARS = process.env.AVAILABLE_YEARS
	? process.env.AVAILABLE_YEARS.split(",")
			.map((y) => y.trim())
			.filter(Boolean)
	: ["2025", "2026", "2027"];

function createYearSequelize(year) {
	const options = {
		host: DB_HOST,
		dialect: "mysql",
		logging: false,
	};
	if (Number(year) >= 2027) {
		options.dialectOptions = {
			decimalNumbers: true,
		};
	}
	return new Sequelize(`stations-${year}`, DB_USER, DB_PASSWORD, options);
}

const dbConnections = {};
for (const year of AVAILABLE_YEARS) {
	dbConnections[`stations-${year}`] = createYearSequelize(year);
}

function getYearConnection(year) {
	const normalizedYear = String(year || "").trim();
	if (!/^\d{4}$/.test(normalizedYear)) {
		throw new Error(`Invalid year '${year}'`);
	}
	const key = `stations-${normalizedYear}`;
	if (!dbConnections[key]) {
		dbConnections[key] = createYearSequelize(normalizedYear);
	}
	return dbConnections[key];
}

const sequelizeStations2025 = getYearConnection("2025");
const sequelizeStations2026 = getYearConnection("2026");
const sequelizeStations2027 = getYearConnection("2027");

module.exports = {
	sequelizeStations2025,
	sequelizeStations2026,
	sequelizeStations2027,
	dbConnections,
	availableYears: AVAILABLE_YEARS,
	getYearConnection,
	dbConfig: {
		host: DB_HOST,
		user: DB_USER,
		password: DB_PASSWORD,
	},
};
// const { Sequelize } = require("sequelize");
// require("mysql2");
// const sequelizeStations = new Sequelize("elec", "root", "717252160", {
// 	host: "localhost",
// 	dialect: "mysql",
// 	logging: false,
// });

// module.exports = {
// 	sequelizeStations,
// };
