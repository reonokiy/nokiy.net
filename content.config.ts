import { defineCollection, defineContentConfig, z } from '@nuxt/content'

export default defineContentConfig({
  collections: {
    pages: defineCollection({
      type: 'page',
      source: { include: '**/*.md', exclude: ['[[]...404].md'] },
      schema: z.object({
        rawbody: z.string(),
        backLink: z.string().optional(),
        display: z.string().optional(),
        date: z.string().optional(),
        lang: z.string().default('zh'),
        duration: z.string().optional(),
        type: z.string().default('blog'),
        draft: z.boolean().default(false),
        noNav: z.boolean().default(false),
        tocAlwaysOn: z.boolean().default(false),
        redirect: z.string().optional(),
        image: z.string().optional(),
        subtitle: z.string().optional(),
        art: z.string().optional(),
        place: z.string().optional(),
        placeLink: z.string().optional(),
        class: z.string().optional(),
        wrapperClass: z.string().optional(),
      }),
    }),
  },
})
