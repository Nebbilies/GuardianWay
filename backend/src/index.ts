import app from "./app";
import { startNotificationWorker } from "./modules/system/notifications";
export { default as prisma } from "./config/prisma";
export * from "./config/prisma";

const PORT = process.env.PORT || 8000;
app.listen(PORT, () => {
    startNotificationWorker();
    console.log(`Server is running on port ${PORT}`);
});
