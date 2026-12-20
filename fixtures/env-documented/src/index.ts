const apiUrl = process.env.API_URL;
const token = process.env.API_TOKEN;
const databaseUrl = process.env["DATABASE_URL"];
const port = import.meta.env.PORT;

export { apiUrl, databaseUrl, port, token };
