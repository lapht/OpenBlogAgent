import path from "node:path";

import { TopicBacklogStore } from "../backlog";
import { EmbeddingStore } from "../embeddings";
import { ServerStateStore } from "../access";
import { ProfileStore } from "../profile";
import { ManagedSourceStore } from "../sources";
import { SitePostStore } from "../site";
import { AutopilotStore, CalendarStore, SchedulerStore } from "../scheduler";
import { StatsStore } from "../stats";
import { SecretStore } from "../secrets";
import { SettingsStore } from "../settings";
import { runStorageMigrations, SQLiteDatabaseConnection } from "../database";
import {
  ArticleRepository,
  DecisionRepository,
  PromptRepository,
  StepRepository,
  TopicRepository,
  WorkflowRepository
} from "../repositories";
import { MemoryService } from "./service";

export interface CreateSQLiteMemoryServiceOptions {
  filePath?: string;
}

export interface SQLiteMemoryServiceHandle {
  memoryService: MemoryService;
  /** The topic candidate backlog in the same database. */
  backlog: TopicBacklogStore;
  /** Scheduler lock and usage totals in the same database. */
  scheduler: SchedulerStore;
  /** The runs the autopilot looks after (ADR-058) in the same database. */
  autopilot: AutopilotStore;
  /** The publishing calendar (ADR-067) in the same database. */
  calendar: CalendarStore;
  /** Tracker views and Search Console rows (ADR-068) in the same database. */
  stats: StatsStore;
  /** Versions of the stored runtime settings in the same database. */
  settings: SettingsStore;
  /** Encrypted credentials in the same database. */
  secrets: SecretStore;
  /** Embedding vectors for semantic duplicate detection in the same database. */
  embeddings: EmbeddingStore;
  /** Dashboard access: password hash, learned hosts, sessions (ADR-056). */
  serverState: ServerStateStore;
  /** Versions of the editorial profile built from the subjects (ADR-060). */
  profiles: ProfileStore;
  /** Sources the agent found and keeps by itself (ADR-061). */
  sources: ManagedSourceStore;
  /** The blog's live posts read from the publisher, for internal links (ADR-065). */
  sitePosts: SitePostStore;
  /** A consistent copy of the whole database (online backup), for trial runs. */
  backup(filePath: string): Promise<void>;
  disconnect(): Promise<void>;
}

export async function createSQLiteMemoryService(
  options: CreateSQLiteMemoryServiceOptions = {}
): Promise<SQLiteMemoryServiceHandle> {
  const dbPath = options.filePath ?? path.resolve(process.cwd(), "data", "openblog-memory.db");
  const connection = new SQLiteDatabaseConnection({ filePath: dbPath });
  await connection.connect();

  const db = connection.getDatabase();
  runStorageMigrations(db);

  const sitePosts = new SitePostStore(db);
  const memoryService = new MemoryService(
    new WorkflowRepository(db),
    new TopicRepository(db),
    new PromptRepository(db),
    new ArticleRepository(db),
    new StepRepository(db),
    (fn) => db.transaction(fn)(),
    new DecisionRepository(db),
    sitePosts
  );

  return {
    memoryService,
    backlog: new TopicBacklogStore(db),
    scheduler: new SchedulerStore(db),
    autopilot: new AutopilotStore(db),
    calendar: new CalendarStore(db),
    stats: new StatsStore(db),
    settings: new SettingsStore(db),
    secrets: new SecretStore(db),
    embeddings: new EmbeddingStore(db),
    serverState: new ServerStateStore(db),
    profiles: new ProfileStore(db),
    sources: new ManagedSourceStore(db),
    sitePosts,
    async backup(filePath: string): Promise<void> {
      await db.backup(filePath);
    },
    async disconnect(): Promise<void> {
      await connection.disconnect();
    }
  };
}
