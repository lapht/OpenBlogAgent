import type { Database } from "better-sqlite3";

/**
 * What a vector stands for: a stored article (by run id), a topic candidate (by URL key) or a
 * live post of the blog (by address, ADR-065).
 */
export type EmbeddingKind = "article" | "topic" | "post";

export interface StoredEmbedding {
  vector: Float32Array;
  /** SHA-256 of the embedded text, so an unchanged text is not embedded again. */
  textHash: string;
}

/** A stored article that a new topic or article can duplicate, with its vector. */
export interface ArticleEmbedding {
  workflowId: string;
  title: string | null;
  vector: Float32Array;
}

/** A stored article without a vector for a model, with what its text is built from. */
export interface ArticleToEmbed {
  workflowId: string;
  title: string | null;
  topic: string;
  seo: Record<string, unknown>;
}

/** Runs whose article can be duplicated: the same statuses as the exact slug and title check. */
const DUPLICABLE = "('published', 'awaiting_approval', 'needs_review')";

const toBlob = (vector: ArrayLike<number>): Buffer => Buffer.from(Float32Array.from(vector).buffer);

const fromBlob = (blob: Buffer, dimension: number): Float32Array => {
  // Copy: the Buffer may be a view into a larger pool with an unaligned offset.
  const copy = new Uint8Array(blob.byteLength);
  copy.set(blob);
  return new Float32Array(copy.buffer, 0, dimension);
};

/**
 * Embedding vectors (float32 BLOBs) keyed by kind, reference and model id. A vector is only ever
 * read back for the model it was made with, so a model change never compares incompatible vectors.
 */
export class EmbeddingStore {
  constructor(private readonly db: Database) {}

  put(params: {
    kind: EmbeddingKind;
    refId: string;
    model: string;
    vector: ArrayLike<number>;
    textHash: string;
    now?: Date;
  }): void {
    this.db
      .prepare(
        `INSERT INTO embeddings (kind, ref_id, model, dimension, vector, text_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (kind, ref_id, model) DO UPDATE SET
           dimension = excluded.dimension,
           vector = excluded.vector,
           text_hash = excluded.text_hash,
           created_at = excluded.created_at`
      )
      .run(
        params.kind,
        params.refId,
        params.model,
        params.vector.length,
        toBlob(params.vector),
        params.textHash,
        (params.now ?? new Date()).toISOString()
      );
  }

  get(kind: EmbeddingKind, refId: string, model: string): StoredEmbedding | null {
    const row = this.db
      .prepare(
        "SELECT dimension, vector, text_hash FROM embeddings WHERE kind = ? AND ref_id = ? AND model = ?"
      )
      .get(kind, refId, model) as
      { dimension: number; vector: Buffer; text_hash: string } | undefined;
    return row ? { vector: fromBlob(row.vector, row.dimension), textHash: row.text_hash } : null;
  }

  /**
   * Vectors of the articles of other runs that are published, awaiting approval or parked, made
   * with `model`. Vectors of another model, or of a failed or rejected run, are left out.
   */
  articleVectors(model: string, excludeWorkflowId?: string): ArticleEmbedding[] {
    const rows = this.db
      .prepare(
        `SELECT e.ref_id AS workflow_id, a.title AS title, e.dimension AS dimension, e.vector AS vector
         FROM embeddings e
         JOIN articles a ON a.workflow_id = e.ref_id
         JOIN workflows w ON w.id = e.ref_id
         WHERE e.kind = 'article' AND e.model = ? AND e.ref_id != ?
           AND w.status IN ${DUPLICABLE}
         ORDER BY a.created_at ASC`
      )
      .all(model, excludeWorkflowId ?? "") as Array<{
      workflow_id: string;
      title: string | null;
      dimension: number;
      vector: Buffer;
    }>;
    return rows.map((row) => ({
      workflowId: row.workflow_id,
      title: row.title,
      vector: fromBlob(row.vector, row.dimension)
    }));
  }

  /** Articles that can be duplicated and have no vector for `model` yet, oldest first. */
  articlesWithoutEmbedding(model: string): ArticleToEmbed[] {
    const rows = this.db
      .prepare(
        `SELECT a.workflow_id AS workflow_id, a.title AS title, a.topic AS topic, a.seo_json AS seo_json
         FROM articles a
         JOIN workflows w ON w.id = a.workflow_id
         WHERE w.status IN ${DUPLICABLE}
           AND NOT EXISTS (
             SELECT 1 FROM embeddings e
             WHERE e.kind = 'article' AND e.ref_id = a.workflow_id AND e.model = ?
           )
         ORDER BY a.created_at ASC`
      )
      .all(model) as Array<{
      workflow_id: string;
      title: string | null;
      topic: string;
      seo_json: string;
    }>;
    return rows.map((row) => ({
      workflowId: row.workflow_id,
      title: row.title,
      topic: row.topic,
      seo: parseObject(row.seo_json)
    }));
  }

  /** Number of vectors per model and kind, for status output. */
  counts(): Array<{ kind: EmbeddingKind; model: string; count: number }> {
    return this.db
      .prepare(
        "SELECT kind, model, COUNT(*) AS count FROM embeddings GROUP BY kind, model ORDER BY kind, model"
      )
      .all() as Array<{ kind: EmbeddingKind; model: string; count: number }>;
  }
}

function parseObject(json: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(json);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
