---
title: '后端 06–10：完整社区主链路与工程化'
published: 2026-11-10T10:30:00+08:00
updated: 2026-11-10T10:30:00+08:00
description: 'Day 6–10：评论事务、点赞幂等、Outbox + BullMQ 通知、SSE、OpenAPI、Vitest/Supertest 和 CI。'
tags: [社区全栈, 后端, Redis, BullMQ]
category: 社区全栈实战
draft: false
---

> [!NOTE]
> 后端 06–10。上一篇：[后端 01–05](/blog/posts/node-roadmap-18-community-week-1/)；下一篇：[后端 11–15](/blog/posts/node-roadmap-20-community-week-3/)；前端对应篇：[前端 04–06](/blog/posts/community-fullstack-fe-02-p0b-content-loop/)；合集：[社区全栈实战](/blog/community-fullstack-roadmap/)。

Day 1–5 的服务已经能登录、发帖、看 feed。接下来把评论、点赞、通知和 SSE 补上，再把 OpenAPI、测试和 CI 接进仓库。功能不复杂，麻烦的是事务和幂等，下面按天拆开做。

**这一阶段在练什么**

用事务、唯一约束、幂等和异步，解决“数据不能错”的问题。先保证正确，再谈性能。

### 文件地图

| 文件 | 为什么单独存在 | 以后可能怎么改 |
|---|---|---|
| `comments.service.ts` | 评论和计数必须在同一个事务边界 | 嵌套回复、@、审核 |
| `likes.service.ts` | 点赞幂等靠唯一约束，不靠先查再插 | Redis 计数、分片 |
| `common/outbox.ts` | 业务和事件写入同一事务 | 换 Kafka、加 relay |
| `jobs/*` | 异步副作用集中管理 | 重试、退避、DLQ、积压监控 |
| `notifications.*` | SSE 连接和通知读写独立 | WebSocket、推送、多端 |
| `common/openapi.ts` | 契约是前后端共同边界 | 生成 client、契约测试 |
| `tests/*` | 把幂等和事务固定成回归 | 契约、E2E、压测 |

**怎么判断**

先问失败会怎样：能不能重试、会不会重复、要不要补偿。答案决定用事务、唯一键还是队列。

---

## Day 6：评论与事务计数

**今天目标**：评论成功时计数 +1；事务失败时评论和计数一起回滚。

### 1. 写 comments.service.ts

路径：`apps/api/src/modules/comments/comments.service.ts`：

```ts
import { prisma } from '../../common/db.js';
import { AppError } from '../../common/errors.js';

export async function createComment(
  postId: bigint,
  authorId: bigint,
  input: { content: string; parentId?: string },
) {
  const post = await prisma.post.findFirst({
    where: { id: postId, status: 'published' },
    select: { id: true, authorId: true },
  });
  if (!post) throw new AppError('POST_NOT_FOUND', 404, 'Post not found');

  let parentId: bigint | undefined;
  if (input.parentId) {
    // 回复只能指向同一帖子下的已发布评论，避免跨帖串楼
    parentId = BigInt(input.parentId);
    const parent = await prisma.comment.findFirst({
      where: { id: parentId, postId, status: 'published' },
      select: { id: true },
    });
    if (!parent) throw new AppError('PARENT_COMMENT_NOT_FOUND', 404, 'Parent comment not found');
  }

  // 评论和计数必须同事务：任何一步失败一起回滚
  const comment = await prisma.$transaction(async (tx) => {
    const created = await tx.comment.create({
      data: { postId, authorId, parentId, content: input.content },
      include: { author: { select: { id: true, nickname: true, avatarUrl: true } } },
    });
    await tx.post.update({
      where: { id: postId },
      data: { commentCount: { increment: 1 } },
    });
    return created;
  });

  return {
    ...comment,
    id: comment.id.toString(),
    postId: comment.postId.toString(),
    authorId: comment.authorId.toString(),
    parentId: comment.parentId?.toString() ?? null,
    author: { ...comment.author, id: comment.author.id.toString() },
  };
}

export async function listComments(postId: bigint, limit = 50) {
  const rows = await prisma.comment.findMany({
    where: { postId, status: 'published' },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: limit,
    include: { author: { select: { id: true, nickname: true, avatarUrl: true } } },
  });

  return rows.map((comment) => ({
    ...comment,
    id: comment.id.toString(),
    postId: comment.postId.toString(),
    authorId: comment.authorId.toString(),
    parentId: comment.parentId?.toString() ?? null,
    author: { ...comment.author, id: comment.author.id.toString() },
  }));
}
```

### 2. 写 comments.routes.ts

参数解析直接复用 Day 5 写的 `apps/api/src/common/params.ts`，不要再用 `BigInt(req.params.postId ?? '')`。

路径：`apps/api/src/modules/comments/comments.routes.ts`：

```ts
import { Router } from 'express';
import { requireAuth } from '../../common/auth.js';
import { asyncHandler } from '../../common/middleware.js';
import { parseBigIntId } from '../../common/params.js';
import { createComment, listComments } from './comments.service.js';

export const commentsRouter = Router({ mergeParams: true });

commentsRouter.get('/', asyncHandler(async (req, res) => {
  res.json({ items: await listComments(parseBigIntId(req.params.postId, 'postId')) });
}));

commentsRouter.post('/', requireAuth, asyncHandler(async (req, res) => {
  res.status(201).json(
    await createComment(parseBigIntId(req.params.postId, 'postId'), BigInt(req.user!.sub), req.body),
  );
}));
```

`apps/api/src/app.ts` 只改两处：顶部 import 区加一行，路由区在 `app.use('/api/v1/feed', feedRouter)` 之后加一行。其余代码保持 Day 5 的完整文件不变。

```ts
// 插到 apps/api/src/app.ts 顶部的 import 区，按字母序放 feed 路由附近
import { commentsRouter } from './modules/comments/comments.routes.js';

// 插到 app.use('/api/v1/feed', feedRouter); 之后
app.use('/api/v1/posts/:postId/comments', commentsRouter);
```

### 3. 验收

```bash
curl -i -X POST http://127.0.0.1:3000/api/v1/posts/<POST_ID>/comments \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"content":"第一条评论"}'
```

- 评论 201，帖子 `commentCount +1`
- 评论不存在的帖子 → 404
- 临时在事务里 `throw`，确认评论和计数一起回滚

**产出**：commit `feat: add comments with transactional counter`。

---

## Day 7：点赞与取消点赞幂等

**今天目标**：同一用户重复点赞只加 1；取消两次不会变负；点赞和取消点赞都只允许操作 `published` 帖子。

### 1. 写 likes.service.ts

路径：`apps/api/src/modules/likes/likes.service.ts`：

```ts
import { prisma } from '../../common/db.js';
import { AppError } from '../../common/errors.js';

export async function likePost(postId: bigint, userId: bigint) {
  return prisma.$transaction(async (tx) => {
    const post = await tx.post.findFirst({
      where: { id: postId, status: 'published' },
      select: { id: true, authorId: true },
    });
    if (!post) throw new AppError('POST_NOT_FOUND', 404, 'Post not found');

    // 唯一约束 + skipDuplicates = 幂等：重复点赞不会插第二行
    const created = await tx.like.createMany({
      data: [{ userId, targetType: 'post', targetId: postId }],
      skipDuplicates: true,
    });

    if (created.count === 1) {
      // 只有真正插入成功才改计数，重复请求不会把计数加爆
      await tx.post.update({
        where: { id: postId },
        data: { likeCount: { increment: 1 } },
      });
    }

    return { liked: true, changed: created.count === 1, authorId: post.authorId.toString() };
  });
}

export async function unlikePost(postId: bigint, userId: bigint) {
  return prisma.$transaction(async (tx) => {
    const post = await tx.post.findFirst({
      where: { id: postId, status: 'published' },
      select: { id: true },
    });
    // 取消点赞也必须校验 published：待审核/已拒绝的帖子不允许操作
    if (!post) throw new AppError('POST_NOT_FOUND', 404, 'Post not found');

    const deleted = await tx.like.deleteMany({
      where: { userId, targetType: 'post', targetId: postId },
    });

    if (deleted.count === 1) {
      // 只有真正删掉点赞才减计数；取消不存在的点赞不会把计数减成负数
      await tx.post.updateMany({
        where: { id: postId, likeCount: { gt: 0 } },
        data: { likeCount: { decrement: 1 } },
      });
    }

    return { liked: false, changed: deleted.count === 1 };
  });
}
```

> 返回体里的 `authorId` 是 Prisma 的 BigInt，必须先 `.toString()`；`res.json()` 不能直接序列化 BigInt，否则接口会在响应阶段报 `Do not know how to serialize a BigInt` 并返回 500。

### 2. 写 likes.routes.ts

路径：`apps/api/src/modules/likes/likes.routes.ts`：

```ts
import { Router } from 'express';
import { requireAuth } from '../../common/auth.js';
import { asyncHandler } from '../../common/middleware.js';
import { parseBigIntId } from '../../common/params.js';
import { likePost, unlikePost } from './likes.service.js';

export const likesRouter = Router({ mergeParams: true });

likesRouter.post('/', requireAuth, asyncHandler(async (req, res) => {
  res.json(await likePost(parseBigIntId(req.params.postId, 'postId'), BigInt(req.user!.sub)));
}));

likesRouter.delete('/', requireAuth, asyncHandler(async (req, res) => {
  res.json(await unlikePost(parseBigIntId(req.params.postId, 'postId'), BigInt(req.user!.sub)));
}));
```

`apps/api/src/app.ts` 同样只加两行：import 区和路由区。插入位置与上一天相同：

```ts
// 插到 apps/api/src/app.ts 顶部的 import 区
import { likesRouter } from './modules/likes/likes.routes.js';

// 插到 app.use('/api/v1/posts/:postId/comments', commentsRouter); 之后
app.use('/api/v1/posts/:postId/like', likesRouter);
```

### 3. 验收

```bash
curl -s -X POST -H "Authorization: Bearer $TOKEN" http://127.0.0.1:3000/api/v1/posts/<POST_ID>/like
curl -s -X POST -H "Authorization: Bearer $TOKEN" http://127.0.0.1:3000/api/v1/posts/<POST_ID>/like
```

第一次 `changed: true`，第二次 `changed: false`；`likeCount = 1`。取消两次后 `likeCount = 0`，不会为负；对 `pending`/`rejected` 帖子点赞或取消点赞都返回 404。

**产出**：commit `feat: add idempotent likes`。

---

## Day 8：Outbox + BullMQ 通知

**今天目标**：评论/点赞/关注产生通知；自己操作自己不通知；重复事件不重复通知。

### 1. 扩展 Prisma

在 `apps/api/prisma/schema.prisma` **文件末尾**追加（放在 Day 3 的 `Follow` 模型之后，与已有 model 平级）：

```prisma
enum NotificationType {
  like
  comment
  follow
  system
}

enum OutboxStatus {
  pending
  processing
  done
  failed
}

model OutboxEvent {
  id          BigInt       @id @default(autoincrement())
  type        String       @db.VarChar(64)
  payload     Json
  status      OutboxStatus @default(pending)
  retryCount  Int          @default(0) @map("retry_count")
  createdAt   DateTime     @default(now()) @map("created_at")
  processedAt DateTime?    @map("processed_at")
  @@index([status, createdAt])
  @@map("outbox_events")
}

model Notification {
  id         BigInt           @id @default(autoincrement())
  eventId    String?          @unique @map("event_id") @db.VarChar(64)
  userId     BigInt           @map("user_id")
  type       NotificationType
  actorId    BigInt?          @map("actor_id")
  targetType String?          @map("target_type") @db.VarChar(32)
  targetId   BigInt?          @map("target_id")
  payload    Json?
  readAt     DateTime?        @map("read_at")
  createdAt  DateTime         @default(now()) @map("created_at")
  user       User             @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@index([userId, createdAt])
  @@map("notifications")
}
```

还要回到 `model User` 内部补一条反向关系。位置：`refreshTokens RefreshToken[]` 这一行之后，和已有的 `posts`、`comments`、`likes` 关系字段放在一起：

```prisma
model User {
  // ...前面的字段保持不变
  refreshTokens RefreshToken[]
  notifications Notification[]
  roles         UserRole[]
  posts         Post[]
  comments      Comment[]
  likes         Like[]
  following     Follow[]       @relation("follower")
  followers     Follow[]       @relation("followee")
  @@index([createdAt])
  @@map("users")
}
```

执行：

```bash
pnpm --filter api exec prisma migrate dev --name add_outbox_notifications
pnpm --filter api add bullmq ioredis
```

### 2. 写 Redis 与队列

路径：`apps/api/src/common/redis.ts`：

```ts
import { Redis } from 'ioredis';
import { config } from './config.js';

export const redis = new Redis(config.REDIS_URL, {
  maxRetriesPerRequest: null,
  enableReadyCheck: true,
  connectTimeout: 3000,
});
```

> ioredis 6 的 TS 类型在 NodeNext 下用命名导入 `{ Redis }`；默认导入会报 TS2351。BullMQ 复用这个连接时，`maxRetriesPerRequest` 必须是 `null`。

路径：`apps/api/src/jobs/queue.ts`：

```ts
import { Queue } from 'bullmq';
import { redis } from '../common/redis.js';

export const notificationQueue = new Queue('notifications', {
  connection: redis,
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: 'exponential', delay: 1000 },
    removeOnComplete: 1000,
    removeOnFail: 5000,
  },
});
```

### 3. 写 Outbox 工具与 worker

路径：`apps/api/src/common/outbox.ts`：

```ts
import type { Prisma } from '@prisma/client';

// 必须传事务客户端：业务写入和事件写入要么一起成功，要么一起回滚
export async function enqueueOutbox(
  tx: Prisma.TransactionClient,
  type: string,
  payload: Record<string, unknown>,
) {
  await tx.outboxEvent.create({
    data: { type, payload: payload as unknown as Prisma.InputJsonValue },
  });
}
```

路径：`apps/api/src/jobs/outbox.worker.ts`：

```ts
import { prisma } from '../common/db.js';
import { logger } from '../common/logger.js';
import { notificationQueue } from './queue.js';

let ticking = false;

async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    const events = await prisma.outboxEvent.findMany({
      where: { status: 'pending' },
      orderBy: { id: 'asc' },
      take: 20,
    });

    for (const event of events) {
      const claimed = await prisma.outboxEvent.updateMany({
        where: { id: event.id, status: 'pending' },
        data: { status: 'processing' },
      });
      // 条件更新抢占事件：多实例同时跑也只有一个 worker 能处理
      if (claimed.count === 0) continue;

      try {
        await notificationQueue.add(event.type, event.payload, {
          jobId: `outbox-${event.id}`,
        });
        await prisma.outboxEvent.update({
          where: { id: event.id },
          data: { status: 'done', processedAt: new Date() },
        });
      } catch (error) {
        await prisma.outboxEvent.update({
          where: { id: event.id },
          data: { status: 'failed', retryCount: { increment: 1 } },
        });
        logger.error({ err: error, eventId: event.id.toString() }, 'outbox dispatch failed');
      }
    }
  } finally {
    ticking = false;
  }
}

export function startOutboxWorker() {
  const timer = setInterval(() => void tick(), 1000);
  void tick();
  return () => clearInterval(timer);
}
```

### 4. 写通知 worker

路径：`apps/api/src/jobs/notification.worker.ts`：

```ts
import { Worker } from 'bullmq';
import type { Prisma } from '@prisma/client';
import { prisma } from '../common/db.js';
import { logger } from '../common/logger.js';
import { redis } from '../common/redis.js';

type Payload = {
  actorId?: string;
  recipientId?: string;
  targetType?: string;
  targetId?: string;
  postId?: string;
  commentId?: string;
  followerId?: string;
  followeeId?: string;
};

function typeOf(name: string) {
  if (name === 'like.created') return 'like';
  if (name === 'comment.created') return 'comment';
  if (name === 'follow.created') return 'follow';
  return 'system';
}

export const notificationWorker = new Worker(
  'notifications',
  async (job) => {
    if (!job.id) return;
    const payload = job.data as Payload;
    const actorId = payload.actorId ?? payload.followerId;
    const recipientId = payload.recipientId ?? payload.followeeId;
    if (!actorId || !recipientId || actorId === recipientId) return;

    // eventId 唯一：重复投递只会命中 update，不会产生第二条通知
    const notification = await prisma.notification.upsert({
      where: { eventId: job.id },
      update: {},
      create: {
        eventId: job.id,
        userId: BigInt(recipientId),
        type: typeOf(job.name),
        actorId: BigInt(actorId),
        targetType: payload.targetType ?? (payload.postId ? 'post' : payload.commentId ? 'comment' : null),
        targetId: payload.targetId
          ? BigInt(payload.targetId)
          : payload.postId
            ? BigInt(payload.postId)
            : payload.commentId
              ? BigInt(payload.commentId)
              : null,
        payload: payload as unknown as Prisma.InputJsonValue,
      },
    });

    await redis.publish(
      `notify:${recipientId}`,
      JSON.stringify({
        id: notification.id.toString(),
        type: notification.type,
        actorId: notification.actorId?.toString() ?? null,
        targetType: notification.targetType,
        targetId: notification.targetId?.toString() ?? null,
        createdAt: notification.createdAt,
      }),
    );
  },
  { connection: redis, concurrency: 10 },
);

notificationWorker.on('failed', (job, error) => {
  logger.error({ err: error, jobId: job?.id }, 'notification job failed');
});
```

`apps/api/src/server.ts` 改完后的完整文件（在 Day 2 版本上启动两个 worker）：

```ts
import { config } from './common/config.js';
import { logger } from './common/logger.js';
import { startOutboxWorker } from './jobs/outbox.worker.js';
import './jobs/notification.worker.js';
import { createApp } from './app.js';

const app = createApp();
startOutboxWorker();

app.listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'API listening');
});
```

### 5. 业务事务写 Outbox

**评论成功分支**：改 `apps/api/src/modules/comments/comments.service.ts`。在 `createComment` 的事务里，`tx.post.update(...)` 之后、`return created` 之前插入 `enqueueOutbox`。下面是改完的事务块：

```ts
// apps/api/src/modules/comments/comments.service.ts
// 顶部 import 区追加
import { enqueueOutbox } from '../../common/outbox.js';

// createComment 内部：替换原来的 prisma.$transaction 回调
const comment = await prisma.$transaction(async (tx) => {
  const created = await tx.comment.create({
    data: { postId, authorId, parentId, content: input.content },
    include: { author: { select: { id: true, nickname: true, avatarUrl: true } } },
  });
  await tx.post.update({
    where: { id: postId },
    data: { commentCount: { increment: 1 } },
  });
  await enqueueOutbox(tx, 'comment.created', {
    commentId: created.id.toString(),
    postId: postId.toString(),
    actorId: authorId.toString(),
    recipientId: post.authorId.toString(),
  });
  return created;
});
```

**点赞成功分支**：改 `apps/api/src/modules/likes/likes.service.ts` 的 `likePost`。只有真正插入点赞（`created.count === 1`）时才发事件。改完的完整函数：

```ts
// apps/api/src/modules/likes/likes.service.ts
// 顶部 import 区追加
import { enqueueOutbox } from '../../common/outbox.js';

export async function likePost(postId: bigint, userId: bigint) {
  return prisma.$transaction(async (tx) => {
    const post = await tx.post.findFirst({
      where: { id: postId, status: 'published' },
      select: { id: true, authorId: true },
    });
    if (!post) throw new AppError('POST_NOT_FOUND', 404, 'Post not found');

    // 唯一约束 + skipDuplicates = 幂等：重复点赞不会插第二行
    const created = await tx.like.createMany({
      data: [{ userId, targetType: 'post', targetId: postId }],
      skipDuplicates: true,
    });

    if (created.count === 1) {
      // 只有真正插入成功才改计数，重复请求不会把计数加爆
      await tx.post.update({
        where: { id: postId },
        data: { likeCount: { increment: 1 } },
      });
      await enqueueOutbox(tx, 'like.created', {
        targetType: 'post',
        targetId: postId.toString(),
        actorId: userId.toString(),
        recipientId: post.authorId.toString(),
      });
    }

    return { liked: true, changed: created.count === 1, authorId: post.authorId.toString() };
  });
}
```

**关注成功分支**：改 `apps/api/src/modules/users/users.service.ts`。`follow` 原来没有事务，要包进 `prisma.$transaction`，才能让关注关系和 outbox 事件一起提交。改完的完整函数：

```ts
// apps/api/src/modules/users/users.service.ts
// 顶部 import 区追加
import { enqueueOutbox } from '../../common/outbox.js';

export async function follow(followerId: bigint, followeeId: bigint) {
  if (followerId === followeeId) throw new AppError('CANNOT_FOLLOW_SELF', 400, 'Cannot follow yourself');
  const target = await prisma.user.findUnique({ where: { id: followeeId } });
  if (!target || target.status !== 'active') throw new AppError('USER_NOT_FOUND', 404, 'User not found');

  return prisma.$transaction(async (tx) => {
    const result = await tx.follow.createMany({
      data: [{ followerId, followeeId }],
      skipDuplicates: true,
    });

    if (result.count === 1) {
      await enqueueOutbox(tx, 'follow.created', {
        followerId: followerId.toString(),
        followeeId: followeeId.toString(),
        actorId: followerId.toString(),
        recipientId: followeeId.toString(),
      });
    }

    return { created: result.count === 1 };
  });
}
```

### 6. 验收

A 点赞 B 的帖子，1–2 秒后查通知表：

```bash
docker exec -i community-mysql mysql -uroot -proot community \
  -e "SELECT user_id, type, actor_id, event_id FROM notifications ORDER BY id DESC LIMIT 5;"
```

- B 收到 like 通知
- A 点赞自己的帖子不产生通知
- 同一条 outbox 重投不重复插入

**产出**：commit `feat: add outbox worker and notifications`。

---

## Day 9：SSE 实时通知

**今天目标**：B 在线时，点赞通知 1 秒内到达；断线可重连。

### 1. 通知列表与已读

路径：`apps/api/src/modules/notifications/notifications.service.ts`：

```ts
import { prisma } from '../../common/db.js';

export async function listNotifications(userId: bigint, limit = 20) {
  const rows = await prisma.notification.findMany({
    where: { userId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit,
  });
  return rows.map((row) => ({
    ...row,
    id: row.id.toString(),
    userId: row.userId.toString(),
    actorId: row.actorId?.toString() ?? null,
    targetId: row.targetId?.toString() ?? null,
  }));
}

export async function markRead(userId: bigint) {
  const result = await prisma.notification.updateMany({
    where: { userId, readAt: null },
    data: { readAt: new Date() },
  });
  return { updated: result.count };
}
```

### 2. SSE 路由

路径：`apps/api/src/modules/notifications/notifications.routes.ts`：

```ts
import { Router } from 'express';
import { requireAuth } from '../../common/auth.js';
import { asyncHandler } from '../../common/middleware.js';
import { redis } from '../../common/redis.js';
import { listNotifications, markRead } from './notifications.service.js';

export const notificationsRouter = Router();

notificationsRouter.get('/', requireAuth, asyncHandler(async (req, res) => {
  res.json({ items: await listNotifications(BigInt(req.user!.sub)) });
}));

notificationsRouter.post('/read', requireAuth, asyncHandler(async (req, res) => {
  res.json(await markRead(BigInt(req.user!.sub)));
}));

notificationsRouter.get('/stream', requireAuth, async (req, res) => {
  const userId = req.user!.sub;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  // 关掉 Nginx 缓冲，否则事件会被攒到连接结束才发出去
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const subscriber = redis.duplicate();
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  // 先注册清理，再等待订阅。客户端可能在 Redis 返回前离开。
  res.once('close', () => {
    clearInterval(heartbeat);
    subscriber.disconnect();
  });

  subscriber.on('message', (_channel, message) => {
    if (!res.destroyed && !res.writableEnded) {
      res.write(`event: notification\ndata: ${message}\n\n`);
    }
  });

  try {
    await subscriber.subscribe(`notify:${userId}`);
    if (res.destroyed || res.writableEnded) return;
    // 心跳防止代理把长时间没有数据的 SSE 连接断掉。
    heartbeat = setInterval(() => {
      if (!res.writableNeedDrain) res.write(': ping\n\n');
    }, 15_000);
  } catch (error) {
    if (res.destroyed) return;
    console.error('SSE 订阅失败', error);
    res.end();
  }
});
```

`apps/api/src/app.ts` 还是只加两行，插入位置在 `app.use('/api/v1/feed', feedRouter);` 之后：

```ts
// 插到 apps/api/src/app.ts 顶部的 import 区
import { notificationsRouter } from './modules/notifications/notifications.routes.js';

// 插到 app.use('/api/v1/feed', feedRouter); 之后
app.use('/api/v1/notifications', notificationsRouter);
```

### 3. 验收

终端 A：

```bash
curl -N -H "Authorization: Bearer $USER_B_TOKEN" \
  http://127.0.0.1:3000/api/v1/notifications/stream
```

终端 B 用 A 点赞 B 的帖子。预期终端 A 1 秒内出现：

```text
event: notification
data: {"id":"...","type":"like",...}
```

断开客户端后检查 Redis 订阅和心跳都已清理。再测一次「订阅还没建立就退出」，确保异步订阅结束时不会补建心跳。重新连接后可请求未读列表。

**常见错误** · Nginx 缓冲了 SSE 数据，发布与订阅使用了不同频道，或者响应关闭后仍保留订阅。Node.js 的 `req.close` 也会在请求体读完时触发，这里用 `res.once('close', ...)` 跟踪响应生命周期。[Node.js 响应生命周期](https://nodejs.org/api/http.html#class-httpserverresponse)

**产出**：commit `feat: add sse notifications`。

---

## Day 10：OpenAPI、测试、CI

**今天目标**：接口有文档、主链路有测试、提交即跑 CI。

### 1. OpenAPI

```bash
pnpm --filter api add @asteasolutions/zod-to-openapi swagger-ui-express
pnpm --filter api add -D @types/swagger-ui-express
```

路径：`apps/api/src/common/openapi.ts`：

```ts
import { OpenAPIRegistry, OpenApiGeneratorV3 } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';

// 契约只注册一次，Swagger 和前端生成的 client 共用同一份定义
export const registry = new OpenAPIRegistry();

registry.registerPath({
  method: 'get',
  path: '/api/v1/feed',
  summary: '关注流',
  request: {
    query: z.object({
      limit: z.coerce.number().int().min(1).max(50).default(20),
      cursor: z.string().optional(),
    }),
  },
  responses: {
    200: { description: 'feed page' },
    401: { description: 'unauthorized' },
  },
});

export function buildOpenApiDocument() {
  return new OpenApiGeneratorV3(registry.definitions).generateDocument({
    openapi: '3.0.0',
    info: { title: 'Community API', version: '1.0.0' },
  });
}
```

`apps/api/src/app.ts` 到 Day 10 的完整文件（把前面所有路由和 Swagger 放在一起，方便一次核对）：

```ts
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import type { Express } from 'express';
import swaggerUi from 'swagger-ui-express';
import { config } from './common/config.js';
import { errorHandler, notFound, requestId } from './common/middleware.js';
import { buildOpenApiDocument } from './common/openapi.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { commentsRouter } from './modules/comments/comments.routes.js';
import { feedRouter } from './modules/feed/feed.routes.js';
import { likesRouter } from './modules/likes/likes.routes.js';
import { notificationsRouter } from './modules/notifications/notifications.routes.js';
import { postsRouter } from './modules/posts/posts.routes.js';
import { usersRouter } from './modules/users/users.routes.js';

export function createApp(): Express {
  const app = express();

  app.use(requestId);
  app.use(cors({ origin: config.WEB_ORIGIN, credentials: true }));
  app.use(cookieParser());
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1/posts', postsRouter);
  app.use('/api/v1/posts/:postId/comments', commentsRouter);
  app.use('/api/v1/posts/:postId/like', likesRouter);
  app.use('/api/v1/users', usersRouter);
  app.use('/api/v1/feed', feedRouter);
  app.use('/api/v1/notifications', notificationsRouter);
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(buildOpenApiDocument()));

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
```

### 2. 测试

```bash
pnpm --filter api add -D vitest supertest @types/supertest
```

先给 `apps/api/package.json` 的 `scripts` 加一行，否则 `pnpm --filter api test` 找不到测试脚本，会静默退出：

```json
{
  "scripts": {
    "test": "vitest run"
  }
}
```

#### 2.1 初始化测试库

测试库必须和开发库分开。首次执行：

```bash
mysql -uroot -p123456 -e "CREATE DATABASE IF NOT EXISTS community_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"

DATABASE_URL="mysql://root:123456@127.0.0.1:3306/community_test" \
  pnpm --filter api exec prisma migrate deploy

DATABASE_URL="mysql://root:123456@127.0.0.1:3306/community_test" \
  pnpm --filter api exec prisma db seed
```

`seed` 不能省：注册接口要查 `user` 角色，没 seed 会报 `ROLE_NOT_INITIALIZED`。PowerShell 用 `$env:DATABASE_URL="..."` 设置环境变量，不要照抄 `\` 续行。

#### 2.2 写 tests/helpers.ts

`apps/api/tests/helpers.ts` 完整文件：

```ts
import type { Express } from 'express';
import request from 'supertest';
import { prisma } from '../src/common/db.ts';

// 只清业务数据，保留 roles/permissions，seedRoles 负责补齐
export async function resetDb() {
  await prisma.$transaction([
    prisma.notification.deleteMany(),
    prisma.outboxEvent.deleteMany(),
    prisma.like.deleteMany(),
    prisma.comment.deleteMany(),
    prisma.follow.deleteMany(),
    prisma.refreshToken.deleteMany(),
    prisma.userRole.deleteMany(),
    prisma.post.deleteMany(),
    prisma.user.deleteMany(),
  ]);
}

export async function seedRoles() {
  const permissions = [
    { code: 'admin:access', name: '访问后台' },
    { code: 'post:review', name: '审核帖子' },
    { code: 'report:handle', name: '处理举报' },
    { code: 'user:ban', name: '封禁用户' },
  ];
  for (const item of permissions) {
    await prisma.permission.upsert({
      where: { code: item.code },
      update: { name: item.name },
      create: item,
    });
  }

  const userRole = await prisma.role.upsert({
    where: { code: 'user' },
    update: {},
    create: { code: 'user', name: '普通用户' },
  });
  const adminRole = await prisma.role.upsert({
    where: { code: 'admin' },
    update: {},
    create: { code: 'admin', name: '管理员' },
  });

  for (const permission of await prisma.permission.findMany()) {
    await prisma.rolePermission.upsert({
      where: {
        roleId_permissionId: { roleId: adminRole.id, permissionId: permission.id },
      },
      update: {},
      create: { roleId: adminRole.id, permissionId: permission.id },
    });
  }

  return { userRole, adminRole };
}

// 注册并登录，返回可直接放进 Authorization 的 token
export async function registerAndLogin(
  app: Express,
  email = `user-${Date.now()}@test.com`,
) {
  const password = 'Passw0rd!';
  const register = await request(app)
    .post('/api/v1/auth/register')
    .send({ email, password, nickname: 'Test' });
  if (register.status !== 201) {
    throw new Error(`register failed: ${register.status} ${JSON.stringify(register.body)}`);
  }

  const login = await request(app)
    .post('/api/v1/auth/login')
    .send({ email, password });
  if (login.status !== 200) {
    throw new Error(`login failed: ${login.status} ${JSON.stringify(login.body)}`);
  }

  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  return { token: login.body.accessToken as string, userId: user.id, email, password };
}
```

> 测试由 Vitest 直接执行 TS，所以测试文件用 `.ts` 后缀；业务源码仍按 NodeNext 的 `.js` 写法。

#### 2.3 配置 Vitest

`apps/api/vitest.config.ts`：

```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    fileParallelism: false,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'mysql://root:123456@127.0.0.1:3306/community_test',
    },
  },
});
```

#### 2.4 写用例

`apps/api/tests/content.test.ts`：

```ts
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { prisma } from '../src/common/db.ts';
import { registerAndLogin, resetDb, seedRoles } from './helpers.ts';

// 直接拿 createApp 测，不用真的监听端口
const app = createApp();

describe('likes', () => {
  beforeAll(async () => {
    await seedRoles();
  });

  beforeEach(async () => {
    await resetDb();
  });

  it('is idempotent', async () => {
    const { token, userId } = await registerAndLogin(app);
    const post = await prisma.post.create({
      data: { authorId: userId, content: 'hello', status: 'published' },
    });

    const first = await request(app)
      .post(`/api/v1/posts/${post.id}/like`)
      .set('Authorization', `Bearer ${token}`);
    const second = await request(app)
      .post(`/api/v1/posts/${post.id}/like`)
      .set('Authorization', `Bearer ${token}`);

    expect(first.body.changed).toBe(true);
    expect(second.body.changed).toBe(false);
    const updated = await prisma.post.findUniqueOrThrow({ where: { id: post.id } });
    expect(updated.likeCount).toBe(1);
  });
});
```

> `resetDb` 会删除测试库里的帖子、点赞、通知等业务数据，所以务必确认 `DATABASE_URL` 指向 `community_test`，不要指向开发库 `community`。`fileParallelism: false` 避免多个测试文件同时清库。

### 3. CI

`.github/workflows/ci.yml`：

```yaml
name: CI
on: [push, pull_request]

jobs:
  test:
    runs-on: ubuntu-latest
    # 用 service 容器起依赖，CI 不依赖外部 MySQL/Redis
    services:
      mysql:
        image: mysql:8.0
        env:
          MYSQL_ROOT_PASSWORD: root
          MYSQL_DATABASE: community_test
        ports: ['3306:3306']
        options: >-
          --health-cmd="mysqladmin ping -h 127.0.0.1 -uroot -proot"
          --health-interval=10s --health-timeout=5s --health-retries=10
      redis:
        image: redis:7
        ports: ['6379:6379']
    env:
      NODE_ENV: test
      DATABASE_URL: mysql://root:root@127.0.0.1:3306/community_test
      REDIS_URL: redis://127.0.0.1:6379
      JWT_SECRET: 01234567890123456789012345678901
      WEB_ORIGIN: http://localhost:3000
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with: { version: 12.18.0 }
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: pnpm }
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter api exec prisma migrate deploy
      - run: pnpm --filter api exec prisma db seed
      - run: pnpm -r typecheck
      - run: pnpm --filter api test
      - run: pnpm -r build
```

### 4. 验收

- [ ] `/docs` 能打开 OpenAPI
- [ ] `pnpm --filter api test` 全绿
- [ ] CI 绿；故意提交类型错误会红
- [ ] 评论/点赞/关注/通知/SSE 全链路通过
- [ ] 20 并发点赞只加 1

**产出**：commit `test: cover content core and add ci`。

下一步：[后端 11–15](/blog/posts/node-roadmap-20-community-week-3/)，做 NestJS 管理/BFF、RabbitMQ 和可观测性。
