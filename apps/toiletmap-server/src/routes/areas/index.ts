import { Hono } from "hono";
import { createPrismaClient, getDatabaseUrl } from "../../prisma";
import { listAreas } from "../../services/area.service";
import type { AppVariables, Env } from "../../types";

export const areasRouter = new Hono<{
  Variables: AppVariables;
  Bindings: Env;
}>();

areasRouter.get("/", async (c) => {
  const connectionString = getDatabaseUrl(c.env);
  if (!connectionString) {
    throw new Error("No database connection string available");
  }
  const areas = await listAreas(createPrismaClient(connectionString));
  return c.json({
    data: areas,
    count: areas.length,
  });
});
