const { dbConnections, getYearConnection } = require("../connection");

const defaultYear = process.env.YEAR || "2026";
const sequelizeStations = getYearConnection(defaultYear); // Default for current year

// Middleware to read year from request and set db connection
exports.selectDbMiddleware = (req, res, next) => {
	// Read year from x-year header, query param, or body
	const year =
		req.headers["x-year"] || req.query.year || req.body?.year || null;
	req.year = year;

	// Set db connection based on year
	const serverYear = process.env.YEAR;
	if (year && year !== serverYear) {
		req.db = dbConnections[`stations-${year}`] || sequelizeStations;
	} else {
		req.db = sequelizeStations;
	}

	next();
};
