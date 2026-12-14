import type { ILogger } from "@openblog/logger";

import type {
  ExistingPost,
  IPublisher,
  IPublisherManager,
  PublisherManagerConfig,
  PublishArticle,
  PublishResult,
  SitePost
} from "./types";

export class DefaultPublisherManager implements IPublisherManager {
  private readonly publishers = new Map<string, IPublisher>();

  constructor(
    private readonly logger: ILogger,
    publishers: IPublisher[] = [],
    private readonly config: PublisherManagerConfig = {}
  ) {
    for (const publisher of publishers) {
      this.register(publisher);
    }
  }

  register(publisher: IPublisher): void {
    this.publishers.set(publisher.id, publisher);
  }

  async publish(
    article: PublishArticle,
    options?: { publisherId?: string }
  ): Promise<PublishResult> {
    const requestedPublisherId =
      options?.publisherId ?? article.publisherId ?? this.config.defaultPublisherId;

    const publisher = this.resolvePublisher(article, requestedPublisherId);

    if (!publisher) {
      return this.failure("missing_publisher", "No publisher was selected", {
        requestedPublisherId,
        slug: article.slug
      });
    }

    const publisherId = publisher.id;

    this.logger.info("Publishing article", {
      publisherId,
      slug: article.slug,
      title: article.title
    });

    const validation = await publisher.validate(article);

    if (!validation.valid) {
      this.logger.error("Publisher validation failed", {
        publisherId,
        slug: article.slug,
        issues: validation.issues
      });

      return {
        success: false,
        publisherId,
        publisherName: publisher.name,
        error: {
          code: "validation_failed",
          message: "Publisher validation failed",
          details: { issues: validation.issues }
        }
      };
    }

    try {
      const result = await publisher.publish(article);
      if (result.success) {
        this.logger.info("Publishing completed", { publisherId, slug: article.slug });
      } else {
        this.logger.error("Publishing failed", {
          publisherId,
          slug: article.slug,
          errorCode: result.error?.code,
          error: result.error?.message
        });
      }

      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown publishing error";
      this.logger.error("Publishing failed", {
        publisherId,
        slug: article.slug,
        error: message
      });

      return {
        success: false,
        publisherId,
        publisherName: publisher.name,
        error: {
          code: "publish_failed",
          message,
          details: { slug: article.slug }
        }
      };
    }
  }

  async findExisting(
    article: Pick<PublishArticle, "slug">,
    options?: { publisherId?: string }
  ): Promise<ExistingPost | null> {
    const requestedPublisherId = options?.publisherId ?? this.config.defaultPublisherId;
    const publisher = this.resolvePublisher(article as PublishArticle, requestedPublisherId);
    return (await publisher?.findExisting?.(article)) ?? null;
  }

  canSchedule(options?: { publisherId?: string }): boolean {
    const publisher = this.resolvePublisher(
      {} as PublishArticle,
      options?.publisherId ?? this.config.defaultPublisherId
    );
    return publisher?.schedules === true;
  }

  async unpublish(slug: string, options?: { publisherId?: string }): Promise<{ detail: string }> {
    const publisher = this.resolvePublisher(
      { slug } as PublishArticle,
      options?.publisherId ?? this.config.defaultPublisherId
    );
    if (!publisher?.unpublish) {
      throw new Error(`The publisher ${publisher?.id ?? "(none)"} cannot set a post back to draft`);
    }
    return publisher.unpublish(slug);
  }

  async listLivePosts(options?: { publisherId?: string }): Promise<SitePost[] | null> {
    const publisher = this.resolvePublisher(
      {} as PublishArticle,
      options?.publisherId ?? this.config.defaultPublisherId
    );
    return publisher?.listLivePosts ? publisher.listLivePosts() : null;
  }

  private resolvePublisher(
    article: PublishArticle,
    preferredPublisherId?: string
  ): IPublisher | undefined {
    if (preferredPublisherId) {
      const explicitPublisher = this.publishers.get(preferredPublisherId);
      if (explicitPublisher) {
        return explicitPublisher;
      }
    }

    const candidates = Array.from(this.publishers.values());
    const matchingPublisher = candidates.find((publisher) => publisher.supports(article));

    if (matchingPublisher) {
      return matchingPublisher;
    }

    return preferredPublisherId ? this.publishers.get(preferredPublisherId) : undefined;
  }

  private failure(code: string, message: string, details: Record<string, unknown>): PublishResult {
    return {
      success: false,
      publisherId: this.config.defaultPublisherId ?? "",
      publisherName: "publisher-manager",
      error: {
        code,
        message,
        details
      }
    };
  }
}
