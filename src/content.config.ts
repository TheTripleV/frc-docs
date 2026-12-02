import { defineCollection, z } from "astro:content";
import { docsLoader, i18nLoader } from "@astrojs/starlight/loaders";
import { docsSchema, i18nSchema } from "@astrojs/starlight/schema";

const tocEntry = z.union([
  z.string(),
  z.object({ title: z.string(), doc: z.string().optional(), href: z.string().optional() }),
]);

export const collections = {
  // UI strings overrides per language (src/content/i18n/<lang>.json), see Starlight docs
  i18n: defineCollection({ loader: i18nLoader(), schema: i18nSchema() }),
  docs: defineCollection({
    // ids are the plain file paths ("docnames"), e.g. docs/software/index
    loader: docsLoader({ generateId: ({ entry }) => entry.replace(/\\/g, "/").replace(/\.mdx?$/, "") }),
    schema: docsSchema({
      extend: z.object({
        /** like Sphinx's :orphan: - the page is intentionally not in any toctree */
        orphan: z.boolean().optional(),
        toctree: z
          .array(
            z.object({
              caption: z.string().optional(),
              maxdepth: z.number().optional(),
              hidden: z.boolean().optional(),
              titlesonly: z.boolean().optional(),
              mimic: z.boolean().optional(),
              entries: z.array(tocEntry),
            }),
          )
          .optional(),
      }),
    }),
  }),
};
