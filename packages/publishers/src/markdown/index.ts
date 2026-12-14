import { access, copyFile, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { stringify } from "yaml";

import type { ILogger } from "@openblog/logger";

import type {
  ExistingPost,
  IPublisher,
  PublishArticle,
  PublishResult,
  PublisherValidationIssue,
  PublisherValidationResult
} from "../types";
import { imageExtension } from "../site-posts";

export interface MarkdownPublisherConfig {
  outputDir: string;
  /** Replace an existing file with the same slug. Defaults to false: the publish fails instead. */
  overwrite?: boolean;
}

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Reduces arbitrary text (a title, a raw topic) to a slug matching `SLUG_PATTERN`; empty if nothing is left. */
export function slugify(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** True when the file exists and its front matter says `status: draft`. */
async function isDraftFile(filePath: string): Promise<boolean> {
  try {
    const frontMatter = (await readFile(filePath, "utf8")).split(/^---\s*$/m)[1] ?? "";
    return /^status:\s*draft\s*$/m.test(frontMatter);
  } catch {
    return false;
  }
}

export class MarkdownPublisher implements IPublisher {
  readonly id = "markdown";
  readonly name = "Markdown Publisher";

  constructor(
    public readonly config: MarkdownPublisherConfig,
    private readonly logger: ILogger
  ) {}

  /** Creates the output directory if needed and writes, then removes, a probe file in it. */
  async checkConnection(): Promise<{ detail: string }> {
    const dir = path.resolve(this.config.outputDir);
    await mkdir(dir, { recursive: true });
    const probe = path.join(dir, `.openblog-write-check-${process.pid}-${Date.now()}`);
    await writeFile(probe, "");
    await unlink(probe);
    return { detail: `Writable: ${dir}` };
  }

  /** The file a publish would create, unless overwriting is enabled (then nothing is "taken"). */
  async findExisting(article: Pick<PublishArticle, "slug">): Promise<ExistingPost | null> {
    const slug = slugify(article.slug);
    if (this.config.overwrite || !SLUG_PATTERN.test(slug)) {
      return null;
    }
    const outputPath = path.resolve(path.resolve(this.config.outputDir), `${slug}.md`);
    try {
      await access(outputPath);
      return { url: outputPath };
    } catch {
      return null;
    }
  }

  async validate(article: PublishArticle): Promise<PublisherValidationResult> {
    const issues: PublisherValidationIssue[] = [];

    if (!article.title?.trim()) {
      issues.push({ field: "title", message: "Title is required" });
    }

    if (!article.slug?.trim()) {
      issues.push({ field: "slug", message: "Slug is required" });
    }

    if (!article.content?.trim()) {
      issues.push({ field: "content", message: "Content is required" });
    }

    return { valid: issues.length === 0, issues };
  }

  supports(article: PublishArticle): boolean {
    return article.target === undefined || article.target === "markdown";
  }

  async publish(article: PublishArticle): Promise<PublishResult> {
    const validation = await this.validate(article);

    if (!validation.valid) {
      this.logger.error("Markdown publisher validation failed", {
        slug: article.slug,
        issues: validation.issues
      });

      return {
        success: false,
        publisherId: this.id,
        publisherName: this.name,
        error: {
          code: "validation_failed",
          message: "Markdown publisher validation failed",
          details: { issues: validation.issues }
        }
      };
    }

    const slug = slugify(article.slug);

    if (!SLUG_PATTERN.test(slug)) {
      return this.failure("invalid_slug", "Slug has no usable characters", { slug: article.slug });
    }

    const outputDir = path.resolve(this.config.outputDir);
    const outputPath = path.resolve(outputDir, `${slug}.md`);

    if (path.dirname(outputPath) !== outputDir) {
      return this.failure("invalid_slug", "Resolved path is outside the output directory", {
        slug: article.slug
      });
    }

    // The cover goes next to the article as `<slug>.<ext>`; one that may not be copied is linked.
    const coverName = article.cover?.file
      ? `${slug}.${imageExtension(article.cover.contentType)}`
      : undefined;
    const contents = this.buildFrontMatter({ ...article, slug }, coverName ?? article.cover?.url);

    try {
      await mkdir(outputDir, { recursive: true });
      // Going live, or a revision of the draft, replaces the draft this publisher wrote earlier;
      // any other file is protected.
      const replacesDraft =
        (article.status === "publish" || article.revisesDraft === true) &&
        (await isDraftFile(outputPath));
      await writeFile(outputPath, contents, {
        encoding: "utf8",
        flag: this.config.overwrite || replacesDraft ? "w" : "wx"
      });
      if (coverName) await copyFile(article.cover!.file!, path.join(outputDir, coverName));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        return this.failure("already_exists", `File already exists: ${outputPath}`, {
          slug,
          outputPath
        });
      }

      return this.failure("write_failed", error instanceof Error ? error.message : String(error), {
        slug,
        outputPath
      });
    }

    this.logger.info("Markdown publisher wrote article", { outputPath, slug });

    return {
      success: true,
      publisherId: this.id,
      publisherName: this.name,
      outputPath,
      metadata: {
        slug,
        format: "markdown",
        ...(coverName ? { cover: { file: path.join(outputDir, coverName) } } : {})
      }
    };
  }

  private failure(code: string, message: string, details: Record<string, unknown>): PublishResult {
    this.logger.error("Markdown publisher failed", { code, ...details });

    return {
      success: false,
      publisherId: this.id,
      publisherName: this.name,
      error: { code, message, details }
    };
  }

  private buildFrontMatter(article: PublishArticle, image?: string): string {
    const frontMatter = stringify({
      title: article.title,
      slug: article.slug,
      description: article.summary,
      category: article.category,
      tags: article.tags,
      createdAt: article.createdAt,
      updatedAt: article.updatedAt,
      author: article.author,
      language: article.language,
      ...(article.status ? { status: article.status } : {}),
      // The calendar's slot (ADR-067): the file is written when it is due, dated with the slot.
      ...(article.publishAt ? { date: article.publishAt } : {}),
      ...(image && article.cover
        ? {
            image,
            image_alt: article.cover.alt,
            ...(article.cover.caption ? { image_credit: article.cover.caption } : {})
          }
        : {})
    });

    return `---\n${frontMatter}---\n\n${article.content}\n`;
  }
}
