import pg from "pg";
import dotenv from "dotenv";
dotenv.config();

const { Pool } = pg;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

const hostMatch = process.env.DATABASE_URL?.match(/@([^/]+)\//);
console.log(
  `[TT-DB] Pool created — connecting to: ${hostMatch?.[1] || "unknown host"}`,
);

export default pool;
