// src/tools/pages.ts
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ghostApiClient } from "../ghostApi";
import { guardEdit, withContentSha } from "../revisionGuard";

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
const pageMutableFields = {
  html: z.string().optional(),
  lexical: z.string().optional(),
  status: z.string().optional(),
  slug: z.string().optional(),
  visibility: z.string().optional(),
  featured: z.boolean().optional(),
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
};
const addParams = {
  title: z.string(),
  ...pageMutableFields,
};
const editParams = {
  id: z.string(),
  updated_at: z.string(),
  // From the caller's last read (posts_read/pages_read add it). Required: see src/revisionGuard.ts.
  content_sha256: z.string(),
  title: z.string().optional(),
  ...pageMutableFields,
};
const deleteParams = {
  id: z.string(),
};

export function registerPageTools(server: McpServer) {
  server.tool(
    "pages_browse",
    browseParams,
    async (args, _extra) => {
      const pages = await ghostApiClient.pages.browse(args);
      withContentSha(pages);
      return {
        content: [{ type: "text", text: JSON.stringify(pages, null, 2) }],
      };
    }
  );

  server.tool(
    "pages_read",
    readParams,
    async (args, _extra) => {
      const page = await ghostApiClient.pages.read(args);
      withContentSha(page);
      return {
        content: [{ type: "text", text: JSON.stringify(page, null, 2) }],
      };
    }
  );

  server.tool(
    "pages_add",
    addParams,
    async (args, _extra) => {
      const options = args.html ? { source: "html" } : undefined;
      const page = await ghostApiClient.pages.add(args, options);
      withContentSha(page);
      return {
        content: [{ type: "text", text: JSON.stringify(page, null, 2) }],
      };
    }
  );

  server.tool(
    "pages_edit",
    editParams,
    async (args, _extra) => {
      const options = args.html ? { source: "html" } : undefined;
      // Same-second collision guard (see src/revisionGuard.ts).
      await guardEdit(args.id, args.updated_at, args.content_sha256, () => ghostApiClient.pages.read({ id: args.id }));
      const { content_sha256: _sha, ...body } = args;
      const page = await ghostApiClient.pages.edit(body, options);
      withContentSha(page);
      return {
        content: [{ type: "text", text: JSON.stringify(page, null, 2) }],
      };
    }
  );

  server.tool(
    "pages_delete",
    deleteParams,
    async (args, _extra) => {
      await ghostApiClient.pages.delete(args);
      return {
        content: [{ type: "text", text: `Page with id ${args.id} deleted.` }],
      };
    }
  );
}
