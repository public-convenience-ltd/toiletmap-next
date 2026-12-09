import { randomBytes } from "node:crypto";
import type { areas, Prisma, PrismaClientInstance, toilets } from "../../../src/prisma";
import { LooService } from "../../../src/services/loo";
import type {
  Coordinates,
  LooMutationAttributes,
  LooResponse,
} from "../../../src/services/loo/types";
import { getPrismaClient } from "../setup";
import { cleanupManager } from "./cleanup";

type PrismaProvider = () => PrismaClientInstance;

/** A random 24-hex id, as toilets and areas use. */
const generateId = () => randomBytes(12).toString("hex");

class CoordinateSequence {
  #counter = 0;

  next(): Coordinates {
    this.#counter += 1;
    return {
      lat: 51.5 + this.#counter * 0.001,
      lng: -0.12 - this.#counter * 0.001,
    };
  }
}

type AreaFixtureOverrides = {
  id?: string;
  name?: string | null;
  type?: string | null;
  priority?: number | null;
  datasetId?: number | null;
  version?: number | null;
};

class AreaFixtures {
  #counter = 0;

  constructor(private readonly getPrisma: PrismaProvider) {}

  async create(overrides: AreaFixtureOverrides = {}): Promise<areas> {
    const prisma = this.getPrisma();
    this.#counter += 1;
    const area = await prisma.areas.create({
      data: {
        id: overrides.id ?? generateId(),
        name: overrides.name ?? `Area ${this.#counter}`,
        type: overrides.type ?? "borough",
        priority: overrides.priority ?? this.#counter,
        dataset_id: overrides.datasetId ?? 1,
        version: overrides.version ?? 1,
      },
    });
    cleanupManager.trackArea(area.id);
    return area;
  }
}

/** Queued changes, inserted as given and deleted after the file. */
class PendingChangeFixtures {
  constructor(private readonly getPrisma: PrismaProvider) {}

  async create(data: Prisma.pending_changeUncheckedCreateInput) {
    const record = await this.getPrisma().pending_change.create({ data });
    cleanupManager.trackPendingChange(record.id);
    return record;
  }
}

/** Feedback rows, inserted as given and deleted after the file. */
class FeedbackFixtures {
  constructor(private readonly getPrisma: PrismaProvider) {}

  async create(data: Prisma.feedbackUncheckedCreateInput) {
    const record = await this.getPrisma().feedback.create({ data });
    cleanupManager.trackFeedback(record.id);
    return record;
  }
}

type LooFixtureOverrides = LooMutationAttributes & {
  id?: string;
  contributor?: string | null;
};

class LooFixtures {
  private readonly coordinates = new CoordinateSequence();
  private service: LooService | null = null;

  constructor(private readonly getPrisma: PrismaProvider) {}

  private getService() {
    if (!this.service) {
      this.service = new LooService(this.getPrisma());
    }
    return this.service;
  }

  private withDefaults(overrides: LooFixtureOverrides = {}): {
    id: string;
    contributor: string | null;
    mutation: LooMutationAttributes;
  } {
    const { id = generateId(), contributor = "integration-fixture", ...rest } = overrides;

    const hasCustomLocation = Object.hasOwn(overrides, "location");
    const locationValue = hasCustomLocation ? (rest.location ?? null) : this.coordinates.next();

    const mutation: LooMutationAttributes = {
      ...rest,
      location: locationValue,
    };

    if (mutation.name === undefined) {
      mutation.name = `Integration Loo ${randomBytes(3).toString("hex")}`;
    }
    if (mutation.active === undefined) {
      mutation.active = true;
    }
    if (mutation.accessible === undefined) {
      mutation.accessible = true;
    }

    return { id, contributor, mutation };
  }

  async create(overrides: LooFixtureOverrides = {}): Promise<LooResponse> {
    const { id, contributor, mutation } = this.withDefaults(overrides);
    const service = this.getService();
    await service.create(id, mutation, { contributor, sub: null });
    const record = await service.getById(id);
    if (!record) {
      throw new Error("Failed to load loo fixture after creation");
    }
    cleanupManager.trackLoo(record.id);
    return record;
  }

  /** Updates a loo that exists, as a direct write by `contributor` (no version check). */
  async update(id: string, data: LooMutationAttributes, contributor: string): Promise<LooResponse> {
    const service = this.getService();
    const result = await service.updateExisting(id, data, { contributor, sub: null });
    const record = result.status === "updated" ? result.loo : null;
    if (!record) {
      throw new Error(`Failed to update loo fixture (${result.status})`);
    }
    cleanupManager.trackLoo(record.id);
    return record;
  }

  getRawById(id: string): Promise<toilets | null> {
    const prisma = this.getPrisma();
    return prisma.toilets.findUnique({ where: { id } });
  }
}

class FixtureFactory {
  readonly areas: AreaFixtures;
  readonly loos: LooFixtures;
  readonly pendingChanges: PendingChangeFixtures;
  readonly feedback: FeedbackFixtures;
  private prismaInstance: PrismaClientInstance | null = null;
  private readonly prismaProvider: PrismaProvider;

  constructor(prismaOrProvider: PrismaClientInstance | PrismaProvider = getPrismaClient) {
    if (typeof prismaOrProvider === "function") {
      const provider = prismaOrProvider as PrismaProvider;
      this.prismaProvider = () => {
        if (!this.prismaInstance) {
          this.prismaInstance = provider();
        }
        return this.prismaInstance;
      };
    } else {
      this.prismaInstance = prismaOrProvider;
      this.prismaProvider = () => prismaOrProvider;
    }

    this.areas = new AreaFixtures(this.prismaProvider);
    this.loos = new LooFixtures(this.prismaProvider);
    this.pendingChanges = new PendingChangeFixtures(this.prismaProvider);
    this.feedback = new FeedbackFixtures(this.prismaProvider);
  }
}

/** Seeders that track what they insert for cleanup. Pass a client or provider to write with it. */
export const createFixtureFactory = (prisma?: PrismaClientInstance | PrismaProvider) =>
  new FixtureFactory(prisma);

/**
 * A random point in the Highlands, away from other tests' loos, so proximity
 * queries (whose responses are cached per URL) see only this test's loos.
 */
export const uniqueLocation = () => ({
  lat: 56.5 + Math.random() * 1.5,
  lng: -5 + Math.random() * 1.5,
});
