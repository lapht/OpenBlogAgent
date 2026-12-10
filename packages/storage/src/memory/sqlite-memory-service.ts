import path from "node:path";

import { TopicBacklogStore } from "../backlog";
import { EmbeddingStore } from "../embeddings";
import { SchedulerStore } from "../scheduler";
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
  /** Versions of the stored runtime settings in the same database. */
  settings: SettingsStore;
  /** Encrypted credentials in the same database. */
  secrets: SecretStore;
  /** Embedding vectors for semantic duplicate detection in the same database. */
  embeddings: EmbeddingStore;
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

  const memoryService = new MemoryService(
    new WorkflowRepository(db),
    new TopicRepository(db),
    new PromptRepository(db),
    new ArticleRepository(db),
    new StepRepository(db),
    (fn) => db.transaction(fn)(),
    new DecisionRepository(db)
  );

  return {
    memoryService,
    backlog: new TopicBacklogStore(db),
    scheduler: new SchedulerStore(db),
    settings: new SettingsStore(db),
    secrets: new SecretStore(db),
    embeddings: new EmbeddingStore(db),
    async disconnect(): Promise<void> {
      await connection.disconnect();
    }
  };
}
