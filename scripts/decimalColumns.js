// Single source of truth for financial columns converted to DECIMAL(18,2)
// in new-year databases (2027+). All liter quantities and counters remain INT/BIGINT.
const FINANCIAL_DECIMAL_COLUMNS = [
	{ table: "deposits", column: "amount", nullable: false, defaultValue: null },
	{ table: "receives", column: "amount", nullable: false, defaultValue: null },
	{
		table: "credit_sales_settlements",
		column: "amount",
		nullable: false,
		defaultValue: null,
	},
	{
		table: "price_movment_entries",
		column: "creditor",
		nullable: false,
		defaultValue: null,
	},
	{
		table: "price_movment_entries",
		column: "debtor",
		nullable: false,
		defaultValue: null,
	},
	{
		table: "price_movment_entries",
		column: "prev_price",
		nullable: false,
		defaultValue: null,
	},
	{
		table: "price_movment_entries",
		column: "curr_price",
		nullable: false,
		defaultValue: null,
	},
	{
		table: "financial_operations",
		column: "creditor",
		nullable: false,
		defaultValue: "0.00",
	},
	{
		table: "financial_operations",
		column: "debtor",
		nullable: false,
		defaultValue: "0.00",
	},
	{
		table: "substance_price_movments",
		column: "price",
		nullable: false,
		defaultValue: null,
	},
	{
		table: "substance_price_movments",
		column: "prev_price",
		nullable: true,
		defaultValue: null,
	},
	{ table: "incomes", column: "price", nullable: false, defaultValue: null },
	{
		table: "dispensers_movments",
		column: "price",
		nullable: false,
		defaultValue: null,
	},
	{
		table: "stores_movments",
		column: "price",
		nullable: false,
		defaultValue: null,
	},
	{
		table: "tanks_movments",
		column: "price",
		nullable: false,
		defaultValue: null,
	},
	{
		table: "credit_sales",
		column: "price",
		nullable: false,
		defaultValue: null,
	},
	{
		table: "calibrations",
		column: "price",
		nullable: false,
		defaultValue: null,
	},
	{ table: "surplus", column: "price", nullable: false, defaultValue: null },
	{ table: "others", column: "price", nullable: false, defaultValue: null },
	{
		table: "branch_withdrawals",
		column: "price",
		nullable: false,
		defaultValue: null,
	},
	{
		table: "stores_transfers",
		column: "price",
		nullable: false,
		defaultValue: null,
	},
	{
		table: "stocktakings",
		column: "prev_price",
		nullable: false,
		defaultValue: null,
	},
	{
		table: "stocktakings",
		column: "curr_price",
		nullable: false,
		defaultValue: null,
	},
	{
		table: "stocktaking_stores_movments",
		column: "price",
		nullable: false,
		defaultValue: null,
	},
	{
		table: "quantity_deductions",
		column: "price",
		nullable: false,
		defaultValue: null,
	},
	{
		table: "quantity_deductions_stores_movments",
		column: "price",
		nullable: false,
		defaultValue: null,
	},
	{
		table: "annual_stocktaking_surplus_deficits",
		column: "price",
		nullable: false,
		defaultValue: null,
	},
];

module.exports = {
	FINANCIAL_DECIMAL_COLUMNS,
};
