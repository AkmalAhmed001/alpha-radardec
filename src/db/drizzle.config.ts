import { defineConfig } from "drizzle-kit";
import * as dotenv from "dotenv";

dotenv.config();

const sqlHost = process.env.DB_HOST || process.env.SQL_HOST;
const sqlPort = Number(process.env.DB_PORT || process.env.SQL_PORT || 5432);
const sqlDbName = process.env.DB_NAME || process.env.SQL_DB_NAME;
const user = process.env.SQL_ADMIN_USER || process.env.DB_USER || process.env.SQL_USER;
const password = process.env.SQL_ADMIN_PASSWORD || process.env.DB_PASSWORD || process.env.SQL_PASSWORD;
const useSsl = (process.env.DATABASE_SSL || '').trim().toLowerCase() === 'true';

if (!sqlHost) {
  throw new Error("DB_HOST (or SQL_HOST) must be set in environment variables.");
}
if (!sqlDbName) {
  throw new Error("DB_NAME (or SQL_DB_NAME) must be set in environment variables.");
}
if (!user) {
  throw new Error("DB_USER (or SQL_ADMIN_USER) must be set in environment variables.");
}
if (!password) {
  throw new Error("DB_PASSWORD (or SQL_ADMIN_PASSWORD) must be set in environment variables.");
}
console.log(`Using user: ${user} to connect to database ${sqlDbName} at ${sqlHost}:${sqlPort}.`);

export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  schemaFilter: ["public"],
  dbCredentials: {
    host: sqlHost,
    port: sqlPort,
    user: user,
    password: password,
    database: sqlDbName,
    ssl: useSsl ? "require" : false,
  },
  verbose: true,
});
