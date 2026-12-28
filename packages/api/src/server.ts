import { createApp } from "./app.js";
import { startApi } from "./start.js";

startApi(createApp({ apiToken: process.env.CP_API_TOKEN || undefined }));
