// src/tools/posts.ts
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ghostApiClient } from "../ghostApi";
import { guardEdit, withContentSha } from "../revisionGuard";

// Parameter schemas as ZodRawShape (object literals)
const browseParams = {
  filter: z.string().optional(),
  limit: z.number().optional(),
  page: z.number().optional(),
  order: z.string().optional(),
};
const readParams = {
  id: z.string().optional(),
  slug: z.string().optional(),
};
// Shared mutable post fields — accepted by both posts_add and posts_edit.
// Mirrors the Ghost Admin API post resource:
// https://ghost.org/docs/admin-api/#the-post-object
const tagRef = z.union([
  z.string(),
  z.object({
    id: z.string().optional(),
    slug: z.string().optional(),
    name: z.string().optional(),
  }),
]);
const authorRef = z.union([
  z.string(),
  z.object({
    id: z.string().optional(),
    slug: z.string().optional(),
    email: z.string().optional(),
  }),
]);
const postMutableFields = {
  html: z.string().optional(),
  lexical: z.string().optional(),
  status: z.string().optional(),
  slug: z.string().optional(),
  visibility: z.string().optional(),
  featured: z.boolean().optional(),
  email_only: z.boolean().optional(),
  published_at: z.string().optional(),
  custom_excerpt: z.string().optional(),
  feature_image: z.string().optional(),
  feature_image_alt: z.string().optional(),
  feature_image_caption: z.string().optional(),
  meta_title: z.string().optional(),
  meta_description: z.string().optional(),
  og_title: z.string().optional(),
  og_description: z.string().optional(),
  og_image: z.string().optional(),
  twitter_title: z.string().optional(),
  twitter_description: z.string().optional(),
  twitter_image: z.string().optional(),
  codeinjection_head: z.string().optional(),
  codeinjection_foot: z.string().optional(),
  canonical_url: z.string().optional(),
  tags: z.array(tagRef).optional(),
  authors: z.array(authorRef).optional(),
  email_segment: z.string().optional(),
  newsletter: z.object({ id: z.string() }).optional(),
};
const addParams = {
  title: z.string(),
  ...postMutableFields,
};
const editParams = {
  id: z.string(),
  updated_at: z.string(),
  // From the caller's last read (posts_read/pages_read add it). Required: see src/revisionGuard.ts.
  content_sha256: z.string(),
  title: z.string().optional(),
  ...postMutableFields,
};
const deleteParams = {
  id: z.string(),
};

// Ghost's `?newsletter=` query param expects the newsletter SLUG, not its id
// (https://docs.ghost.org/admin-api/posts/sending-a-post). The MCP tool contract
// takes { id }, so resolve id -> slug. If the value already is a slug (or the
// lookup fails for any reason), fall back to passing it through unchanged.
async function resolveNewsletterSlug(idOrSlug: string): Promise<string> {
  try {
    const nl = await ghostApiClient.newsletters.read({ id: idOrSlug });
    if (nl && nl.slug) return nl.slug;
  } catch {
    // fall through
  }
  return idOrSlug;
}

export function registerPostTools(server: McpServer) {
  // Browse posts
  server.tool(
    "posts_browse",
    browseParams,
    async (args, _extra) => {
      const posts = await ghostApiClient.posts.browse(args);
      withContentSha(posts);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(posts, null, 2),
          },
        ],
      };
    }
  );

  // Read post
  server.tool(
    "posts_read",
    readParams,
    async (args, _extra) => {
      const post = await ghostApiClient.posts.read(args);
      withContentSha(post);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(post, null, 2),
          },
        ],
      };
    }
  );

  // Add post
  server.tool(
    "posts_add",
    addParams,
    async (args, _extra) => {
      const { newsletter, email_segment, ...bodyArgs } = args;
      const queryParams: Record<string, unknown> = {};
      if (args.html) queryParams.source = "html";
      // Ghost's `newsletter` query param resolves by SLUG, not id. The tool
      // contract accepts { id }, so resolve id -> slug here. Fall back to the
      // provided value if the lookup fails (caller may have passed a slug).
      if (newsletter) queryParams.newsletter = await resolveNewsletterSlug(newsletter.id);
      if (email_segment) queryParams.email_segment = email_segment;
      // Writer role (Contributor staff token): Ghost only lets a Contributor create posts that
      // list the Contributor as author, so default authors to that user when none are given.
      if (process.env.GHOST_DEFAULT_AUTHOR_ID && !bodyArgs.authors) {
        bodyArgs.authors = [{ id: process.env.GHOST_DEFAULT_AUTHOR_ID }];
      }
      const post = await ghostApiClient.posts.add(bodyArgs, queryParams);
      withContentSha(post);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(post, null, 2),
          },
        ],
      };
    }
  );

  // Edit post
  server.tool(
    "posts_edit",
    editParams,
    async (args, _extra) => {
      const { newsletter, email_segment, content_sha256: _sha, ...bodyArgs } = args;
      const queryParams: Record<string, unknown> = {};
      if (args.html) queryParams.source = "html";
      // Ghost's `newsletter` query param resolves by SLUG, not id. See note in posts_add.
      if (newsletter) queryParams.newsletter = await resolveNewsletterSlug(newsletter.id);
      if (email_segment) queryParams.email_segment = email_segment;
      // Same-second collision guard (see src/revisionGuard.ts).
      await guardEdit(args.id, args.updated_at, args.content_sha256, () => ghostApiClient.posts.read({ id: args.id }));
      const post = await ghostApiClient.posts.edit(bodyArgs, queryParams);
      withContentSha(post);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(post, null, 2),
          },
        ],
      };
    }
  );

  // Delete post
  server.tool(
    "posts_delete",
    deleteParams,
    async (args, _extra) => {
      await ghostApiClient.posts.delete(args);
      return {
        content: [
          {
            type: "text",
            text: `Post with id ${args.id} deleted.`,
          },
        ],
      };
    }
  );
}