import { ready } from "../dist/modules/media/clam.js";
import { until } from "./minio-check.mjs";
process.env.DCHAT_AV_HOST = "127.0.0.1";
process.env.DCHAT_AV_PORT = "13312";
await until("ClamAV", () => ready().catch(() => false), 120000);
console.log("ClamAV 1.5.5 database", await ready());
