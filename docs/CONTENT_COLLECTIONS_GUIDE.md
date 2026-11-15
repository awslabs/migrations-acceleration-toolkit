# Content Collections Implementation Guide

This guide shows how to implement and use Astro Content Collections in your MAT documentation.

## Current Setup

You already have the `docs` collection configured with Starlight's schema. This handles all your documentation pages in `src/content/docs/`.

## Why Use Content Collections?

Content Collections provide:
- **Type safety**: TypeScript types for your content
- **Schema validation**: Ensure frontmatter is correct
- **Better performance**: Optimized content loading
- **Organized content**: Separate different content types
- **Query API**: Easy content filtering and sorting

## Adding New Collections

### Example 1: Blog Posts Collection

Create a blog collection for announcements, release notes, or tutorials.

**1. Update `src/content/config.ts`:**

```typescript
import { defineCollection, z } from 'astro:content';
import { docsSchema } from '@astrojs/starlight/schema';

// Define blog collection schema
const blogCollection = defineCollection({
  type: 'content',
  schema: z.object({
    title: z.string(),
    description: z.string(),
    pubDate: z.date(),
    author: z.string(),
    tags: z.array(z.string()).optional(),
    image: z.string().optional(),
    draft: z.boolean().default(false),
  }),
});

export const collections = {
  docs: defineCollection({ schema: docsSchema() }),
  blog: blogCollection,
};
```

**2. Create blog content directory:**

```bash
mkdir -p src/content/blog
```

**3. Add blog posts:**

```markdown
---
# src/content/blog/v1-release.md
title: "MAT v1.0 Released"
description: "Announcing the first stable release of Migration Acceleration Toolkit"
pubDate: 2024-01-15
author: "MAT Team"
tags: ["release", "announcement"]
---

We're excited to announce the release of MAT v1.0...
```

**4. Query blog posts in a page:**

```astro
---
// src/pages/blog/index.astro
import { getCollection } from 'astro:content';

const blogPosts = await getCollection('blog', ({ data }) => {
  return data.draft !== true;
});

// Sort by date
const sortedPosts = blogPosts.sort(
  (a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf()
);
---

<h1>Blog</h1>
{sortedPosts.map(post => (
  <article>
    <h2><a href={`/blog/${post.slug}`}>{post.data.title}</a></h2>
    <time>{post.data.pubDate.toLocaleDateString()}</time>
    <p>{post.data.description}</p>
  </article>
))}
```

### Example 2: Migration Engines Collection

Create a collection for migration engine documentation.

**1. Update `src/content/config.ts`:**

```typescript
import { defineCollection, z } from 'astro:content';
import { docsSchema } from '@astrojs/starlight/schema';

const enginesCollection = defineCollection({
  type: 'content',
  schema: z.object({
    name: z.string(),
    description: z.string(),
    version: z.string(),
    category: z.enum(['database', 'application', 'infrastructure']),
    status: z.enum(['stable', 'beta', 'experimental']),
    author: z.string(),
    repository: z.string().url().optional(),
    documentation: z.string().url().optional(),
    features: z.array(z.string()),
    requirements: z.object({
      docker: z.string(),
      memory: z.string(),
      cpu: z.string(),
    }).optional(),
  }),
});

export const collections = {
  docs: defineCollection({ schema: docsSchema() }),
  engines: enginesCollection,
};
```

**2. Create engine content:**

```markdown
---
# src/content/engines/oracle-postgresql.md
name: "Oracle to PostgreSQL Migration Engine"
description: "Migrate Oracle databases to Amazon RDS PostgreSQL"
version: "1.0.0"
category: "database"
status: "stable"
author: "AWS"
repository: "https://github.com/aws/mat-oracle-postgresql"
features:
  - "Schema conversion"
  - "Data migration"
  - "Stored procedure translation"
  - "Performance optimization"
requirements:
  docker: "20.10+"
  memory: "4GB"
  cpu: "2 cores"
---

## Overview

This engine provides automated migration from Oracle to PostgreSQL...
```

**3. Display engines:**

```astro
---
// src/pages/engines/index.astro
import { getCollection } from 'astro:content';

const engines = await getCollection('engines');

// Group by category
const byCategory = engines.reduce((acc, engine) => {
  const cat = engine.data.category;
  if (!acc[cat]) acc[cat] = [];
  acc[cat].push(engine);
  return acc;
}, {});
---

<h1>Migration Engines</h1>

{Object.entries(byCategory).map(([category, engines]) => (
  <section>
    <h2>{category}</h2>
    {engines.map(engine => (
      <article>
        <h3>{engine.data.name}</h3>
        <p>{engine.data.description}</p>
        <span class="badge">{engine.data.status}</span>
      </article>
    ))}
  </section>
))}
```

### Example 3: Tutorials Collection

Create structured tutorials with difficulty levels and prerequisites.

**1. Update `src/content/config.ts`:**

```typescript
const tutorialsCollection = defineCollection({
  type: 'content',
  schema: z.object({
    title: z.string(),
    description: z.string(),
    difficulty: z.enum(['beginner', 'intermediate', 'advanced']),
    duration: z.string(), // e.g., "30 minutes"
    prerequisites: z.array(z.string()),
    topics: z.array(z.string()),
    lastUpdated: z.date(),
  }),
});

export const collections = {
  docs: defineCollection({ schema: docsSchema() }),
  tutorials: tutorialsCollection,
};
```

**2. Create tutorial:**

```markdown
---
# src/content/tutorials/first-migration.md
title: "Your First Database Migration"
description: "Learn how to migrate a MySQL database to Amazon RDS"
difficulty: "beginner"
duration: "45 minutes"
prerequisites:
  - "Docker installed"
  - "AWS account"
  - "Basic SQL knowledge"
topics:
  - "database"
  - "mysql"
  - "rds"
lastUpdated: 2024-01-15
---

In this tutorial, you'll learn...
```

## Advanced Patterns

### 1. References Between Collections

Link related content across collections:

```typescript
const tutorialsCollection = defineCollection({
  schema: z.object({
    title: z.string(),
    // Reference to an engine
    engine: z.string(), // slug of engine
    relatedDocs: z.array(z.string()).optional(), // slugs of docs
  }),
});
```

Query with references:

```astro
---
import { getCollection, getEntry } from 'astro:content';

const tutorial = await getEntry('tutorials', 'first-migration');
const engine = await getEntry('engines', tutorial.data.engine);
---

<h1>{tutorial.data.title}</h1>
<p>Uses: <a href={`/engines/${engine.slug}`}>{engine.data.name}</a></p>
```

### 2. Dynamic Routes

Create dynamic pages for each collection entry:

```astro
---
// src/pages/engines/[...slug].astro
import { getCollection } from 'astro:content';

export async function getStaticPaths() {
  const engines = await getCollection('engines');
  return engines.map(engine => ({
    params: { slug: engine.slug },
    props: { engine },
  }));
}

const { engine } = Astro.props;
const { Content } = await engine.render();
---

<h1>{engine.data.name}</h1>
<p>{engine.data.description}</p>
<Content />
```

### 3. Filtering and Sorting

```astro
---
import { getCollection } from 'astro:content';

// Get only stable engines
const stableEngines = await getCollection('engines', ({ data }) => {
  return data.status === 'stable';
});

// Get database engines sorted by name
const dbEngines = await getCollection('engines', ({ data }) => {
  return data.category === 'database';
});
const sorted = dbEngines.sort((a, b) => 
  a.data.name.localeCompare(b.data.name)
);

// Get recent blog posts
const recentPosts = await getCollection('blog');
const recent = recentPosts
  .sort((a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf())
  .slice(0, 5);
---
```

### 4. Data-only Collections

For JSON/YAML data without markdown content:

```typescript
const teamCollection = defineCollection({
  type: 'data', // Not 'content'
  schema: z.object({
    name: z.string(),
    role: z.string(),
    avatar: z.string(),
    bio: z.string(),
    github: z.string().optional(),
  }),
});
```

```json
// src/content/team/john-doe.json
{
  "name": "John Doe",
  "role": "Lead Developer",
  "avatar": "/images/john.jpg",
  "bio": "Migration expert with 10 years experience",
  "github": "johndoe"
}
```

## Complete Example: Enhanced config.ts

```typescript
import { defineCollection, z } from 'astro:content';
import { docsSchema } from '@astrojs/starlight/schema';

// Docs collection (Starlight)
const docsCollection = defineCollection({ 
  schema: docsSchema() 
});

// Blog posts
const blogCollection = defineCollection({
  type: 'content',
  schema: z.object({
    title: z.string(),
    description: z.string(),
    pubDate: z.date(),
    author: z.string(),
    tags: z.array(z.string()).optional(),
    image: z.string().optional(),
    draft: z.boolean().default(false),
  }),
});

// Migration engines
const enginesCollection = defineCollection({
  type: 'content',
  schema: z.object({
    name: z.string(),
    description: z.string(),
    version: z.string(),
    category: z.enum(['database', 'application', 'infrastructure']),
    status: z.enum(['stable', 'beta', 'experimental']),
    author: z.string(),
    repository: z.string().url().optional(),
    features: z.array(z.string()),
    requirements: z.object({
      docker: z.string(),
      memory: z.string(),
      cpu: z.string(),
    }).optional(),
  }),
});

// Tutorials
const tutorialsCollection = defineCollection({
  type: 'content',
  schema: z.object({
    title: z.string(),
    description: z.string(),
    difficulty: z.enum(['beginner', 'intermediate', 'advanced']),
    duration: z.string(),
    prerequisites: z.array(z.string()),
    topics: z.array(z.string()),
    lastUpdated: z.date(),
  }),
});

// Team members (data-only)
const teamCollection = defineCollection({
  type: 'data',
  schema: z.object({
    name: z.string(),
    role: z.string(),
    avatar: z.string(),
    bio: z.string(),
    github: z.string().optional(),
    twitter: z.string().optional(),
  }),
});

// Changelog entries
const changelogCollection = defineCollection({
  type: 'content',
  schema: z.object({
    version: z.string(),
    date: z.date(),
    type: z.enum(['major', 'minor', 'patch']),
    highlights: z.array(z.string()),
  }),
});

export const collections = {
  docs: docsCollection,
  blog: blogCollection,
  engines: enginesCollection,
  tutorials: tutorialsCollection,
  team: teamCollection,
  changelog: changelogCollection,
};
```

## Best Practices

1. **Use TypeScript**: Content Collections provide full type safety
2. **Validate early**: Schema validation catches errors at build time
3. **Organize by type**: Separate collections for different content types
4. **Use enums**: Constrain values to valid options
5. **Add defaults**: Use `.default()` for optional fields
6. **Document schemas**: Add comments to explain field purposes
7. **Keep it simple**: Start with basic schemas, add complexity as needed

## Useful Queries

```typescript
// Get all entries
const all = await getCollection('blog');

// Filter by condition
const published = await getCollection('blog', ({ data }) => !data.draft);

// Get single entry
const post = await getEntry('blog', 'my-post');

// Render content
const { Content } = await post.render();

// Access data
const title = post.data.title;
const slug = post.slug;
```

## Resources

- [Astro Content Collections Docs](https://docs.astro.build/en/guides/content-collections/)
- [Zod Schema Documentation](https://zod.dev/)
- [Starlight Schema Reference](https://starlight.astro.build/reference/configuration/)
