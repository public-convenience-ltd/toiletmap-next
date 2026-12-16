import type { AreaListResponse } from "@toiletmap/api-contract";
import { Hono } from "hono";
import { listAreas } from "../../services/area.service";
import type { AppVariables, Env } from "../../types";
import { prismaClientFor } from "../../with-prisma";

export const areasRouter = new Hono<{
  Variables: AppVariables;
  Bindings: Env;
}>();

areasRouter.get("/", async (c) => {
  const areas = await listAreas(prismaClientFor(c.env, "the areas list"));
  return c.json({
    data: areas,
    count: areas.length,
  } satisfies AreaListResponse);
});
