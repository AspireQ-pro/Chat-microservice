module.exports = function registerProjectRoutes(context) {
  const {
    app, prisma, API_BASE, BACKEND_URL, CHAT_FRONTEND_URL, CHAT_JWT_SECRET,
    UPLOAD_TYPES, parseRoomUpload, mediaStorage, mediaKey, legacyMediaKey,
    sendStoredMedia, startPresignedMediaUpload, verifyUploadToken,
    completePresignedMediaUpload, requireRoomUploadAccess,
    hasAllowedFileSignature, sendError, asyncHandler, generateApiKey,
    encryptContent, decryptContent, decryptMessage, serializeRoomForUser,
    profileAvatarUrl, normalizeLegacyMediaUrl,
    roomMediaStorageKey, resolveProject, authenticateChatJWT,
    parseFeatureFlag, resolveChatCapabilities, getProjectPermissions,
    crypto, jwt, path, io,
  } = context;
app.get("/", (req, res) => {
  res.json({ status: "Chat service is running" });
});

// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
// 1. REGISTER PROJECT â€” Admin creates a project and gets an API key
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•

app.post(
  `${API_BASE}/projects`,
  asyncHandler(async (req, res) => {
    const expectedSecret = process.env.PROJECT_REGISTRATION_SECRET;
    if (!expectedSecret) {
      return sendError(res, 503, "Project registration is disabled");
    }
    const providedSecret = req.headers["x-registration-secret"];
    const expectedBuffer = Buffer.from(expectedSecret);
    const providedBuffer = Buffer.from(String(providedSecret || ""));
    if (
      providedBuffer.length !== expectedBuffer.length ||
      !crypto.timingSafeEqual(providedBuffer, expectedBuffer)
    ) {
      return sendError(res, 401, "Invalid project registration secret");
    }

    const { name } = req.body;
    if (!name) return sendError(res, 400, "Project name is required");
    const capabilities = resolveChatCapabilities(req.body);

    const project = await prisma.project.create({
      data: {
        name,
        apiKey: generateApiKey(),
        plan: capabilities.plan,
        allowGroupChat: capabilities.allowGroupChat,
        allowDirectChat: capabilities.allowDirectChat,
      },
    });
    res.status(201).json({
      id: project.id,
      name: project.name,
      apiKey: project.apiKey,
      plan: project.plan,
      allowGroupChat: project.allowGroupChat,
      allowDirectChat: project.allowDirectChat,
    });
  }),
);

app.patch(
  `${API_BASE}/projects/:id`,
  asyncHandler(async (req, res) => {
    const expectedSecret = process.env.PROJECT_REGISTRATION_SECRET;
    if (!expectedSecret) {
      return sendError(res, 503, "Project administration is disabled");
    }
    const providedSecret = req.headers["x-registration-secret"];
    const expectedBuffer = Buffer.from(expectedSecret);
    const providedBuffer = Buffer.from(String(providedSecret || ""));
    if (
      providedBuffer.length !== expectedBuffer.length ||
      !crypto.timingSafeEqual(providedBuffer, expectedBuffer)
    ) {
      return sendError(res, 401, "Invalid project registration secret");
    }

    const { id } = req.params;
    const existing = await prisma.project.findUnique({ where: { id } });
    if (!existing) return sendError(res, 404, "Project not found");

    const capabilities = resolveChatCapabilities(req.body, existing);
    const updated = await prisma.project.update({
      where: { id },
      data: {
        name: req.body.name && String(req.body.name).trim() ? String(req.body.name).trim() : existing.name,
        plan: capabilities.plan,
        allowGroupChat: capabilities.allowGroupChat,
        allowDirectChat: capabilities.allowDirectChat,
        ...(req.body.isActive !== undefined ? { isActive: Boolean(req.body.isActive) } : {}),
      },
    });

    res.json({
      id: updated.id,
      name: updated.name,
      apiKey: updated.apiKey,
      plan: updated.plan,
      allowGroupChat: updated.allowGroupChat,
      allowDirectChat: updated.allowDirectChat,
      isActive: updated.isActive,
    });
  }),
);

// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
// 2. SYNC USER â€” Project's backend calls this when a user clicks "Chat"
//    Server-to-server: X-API-KEY identifies the project, body has user details
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•

const handleSyncUser = asyncHandler(async (req, res) => {
  const { id, name, email, role, avatarUrl } = req.body || {};
  if (!id || !name) {
    return sendError(res, 400, "id and name are required");
  }

  const safeEmail =
    email && String(email).trim()
      ? String(email).trim()
      : `${String(id)}@noemail.local`;
  const safeRole = role && String(role).trim() ? String(role).trim() : null;
  // avatarUrl is the permanent profile photo URL from Society Management (source of truth).
  // Only update when explicitly sent — undefined means the RBAC version doesn't support it yet,
  // so we leave the existing avatar untouched rather than wiping it.
  const safeAvatarUrl =
    typeof avatarUrl === "string" && avatarUrl.trim()
      ? avatarUrl.trim()
      : undefined;

  let chatUser = await prisma.chatUser.findUnique({
    where: {
      projectId_externalUserId: {
        projectId: req.project.id,
        externalUserId: String(id),
      },
    },
  });

  if (!chatUser) {
    chatUser = await prisma.chatUser.create({
      data: {
        projectId: req.project.id,
        externalUserId: String(id),
        name: String(name),
        email: safeEmail,
        role: safeRole,
        // Include avatarUrl only when Society Management sends it.
        // Clear avatarStorageKey so the externally-managed photo takes precedence.
        ...(safeAvatarUrl !== undefined ? { avatarUrl: safeAvatarUrl, avatarStorageKey: null } : {}),
      },
    });
  } else {
    chatUser = await prisma.chatUser.update({
      where: { id: chatUser.id },
      data: {
        name: String(name),
        email: safeEmail,
        role: safeRole,
        deletedAt: null,
        // When Society Management provides an avatarUrl, it is the source of truth —
        // clear any previously chat-uploaded avatar (avatarStorageKey).
        ...(safeAvatarUrl !== undefined ? { avatarUrl: safeAvatarUrl, avatarStorageKey: null } : {}),
      },
    });
  }

  const capabilities = resolveChatCapabilities(req.body, req.project);

  if (
    req.project &&
    (req.project.allowGroupChat !== capabilities.allowGroupChat ||
      req.project.allowDirectChat !== capabilities.allowDirectChat ||
      req.project.plan !== capabilities.plan) &&
    (req.body.allowGroupChat !== undefined ||
      req.body.groupChat !== undefined ||
      req.body.allowDirectChat !== undefined ||
      req.body.allowIndividualChat !== undefined ||
      req.body.individualChat !== undefined ||
      req.body.subFeatures !== undefined ||
      req.body.features !== undefined ||
      (typeof req.body.plan === "object" && req.body.plan !== null))
  ) {
    await prisma.project.update({
      where: { id: req.project.id },
      data: {
        plan: capabilities.plan,
        allowGroupChat: capabilities.allowGroupChat,
        allowDirectChat: capabilities.allowDirectChat,
      },
    });
    req.project.plan = capabilities.plan;
    req.project.allowGroupChat = capabilities.allowGroupChat;
    req.project.allowDirectChat = capabilities.allowDirectChat;
  }

  const chatToken = jwt.sign(
    {
      userId: chatUser.id,
      projectId: req.project.id,
      name: chatUser.name,
      email: chatUser.email,
      role: chatUser.role || null,
      plan: capabilities.plan,
      allowGroupChat: capabilities.allowGroupChat,
      allowDirectChat: capabilities.allowDirectChat,
    },
    CHAT_JWT_SECRET,
    { expiresIn: "24h" },
  );

  res.json({
    success: true,
    token: chatToken,
    chatUrl: CHAT_FRONTEND_URL,
    projectId: req.project.id,
    plan: capabilities.plan,
    allowGroupChat: capabilities.allowGroupChat,
    allowDirectChat: capabilities.allowDirectChat,
    user: {
      id: chatUser.id,
      name: chatUser.name,
      email: chatUser.email,
      role: chatUser.role || null,
      plan: capabilities.plan,
      allowGroupChat: capabilities.allowGroupChat,
      allowDirectChat: capabilities.allowDirectChat,
    },
    data: {
      token: chatToken,
      chatUrl: CHAT_FRONTEND_URL,
      projectId: req.project.id,
      user: {
        id: chatUser.id,
        name: chatUser.name,
        email: chatUser.email,
      },
    },
  });
});

app.post(`${API_BASE}/users/sync`, resolveProject, handleSyncUser);
app.post(`${API_BASE}/chat/session`, resolveProject, handleSyncUser);
// ── GET /api/projects/current — returns the project ID for a given API key ──
// Server-to-server: X-API-KEY identifies the project. Used by the RBAC service
// to backfill chatProjectId for societies that have a chatApiKey but no projectId.
app.get(
  `${API_BASE}/projects/current`,
  resolveProject,
  (req, res) => {
    res.json({
      id: req.project.id,
      name: req.project.name,
      plan: req.project.plan,
      allowGroupChat: req.project.allowGroupChat,
      allowDirectChat: req.project.allowDirectChat,
      isActive: req.project.isActive,
    });
  },
);

// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
// 2b. BULK SYNC USERS â€” Project's backend pushes its whole member list so every
//     member appears in chat immediately (not only after they open chat).
//     Server-to-server: X-API-KEY identifies the project.
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•

app.post(
  `${API_BASE}/users/bulk-sync`,
  resolveProject,
  asyncHandler(async (req, res) => {
    const users = Array.isArray(req.body?.users) ? req.body.users : [];
    if (users.length === 0) {
      return sendError(res, 400, "users array is required");
    }

    let synced = 0;
    const errors = [];

    for (const u of users) {
      const id = u?.id;
      const name = u?.name;
      if (!id || !name) {
        errors.push({ id: id ?? null, error: "id and name are required" });
        continue;
      }
      const safeEmail =
        u.email && String(u.email).trim()
          ? String(u.email).trim()
          : `${String(id)}@noemail.local`;
      const safeRole =
        u.role && String(u.role).trim() ? String(u.role).trim() : null;

      try {
        await prisma.chatUser.upsert({
          where: {
            projectId_externalUserId: {
              projectId: req.project.id,
              externalUserId: String(id),
            },
          },
          update: { name: String(name), email: safeEmail, role: safeRole, deletedAt: null },
          create: {
            projectId: req.project.id,
            externalUserId: String(id),
            name: String(name),
            email: safeEmail,
            role: safeRole,
          },
        });
        synced++;
      } catch (err) {
        errors.push({ id: String(id), error: err.message });
      }
    }

    let deactivated = 0;
    // bulk-sync is a complete snapshot of the project's society users. Only
    // reconcile removals after every supplied user was synced successfully.
    if (errors.length === 0) {
      const activeExternalUserIds = [...new Set(users.map((u) => String(u.id)))];
      // Collect the internal chat-user IDs before soft-deleting so we can
      // disconnect their sockets and notify the project.
      const toDeactivate = await prisma.chatUser.findMany({
        where: {
          projectId: req.project.id,
          deletedAt: null,
          externalUserId: { notIn: activeExternalUserIds },
        },
        select: { id: true },
      });
      const result = await prisma.chatUser.updateMany({
        where: {
          projectId: req.project.id,
          deletedAt: null,
          externalUserId: { notIn: activeExternalUserIds },
        },
        data: { deletedAt: new Date() },
      });
      deactivated = result.count;
      // Kick sockets and broadcast deactivation for each removed user.
      // Also auto-promote a new group admin in any group where the deactivated
      // user was the sole admin, so groups are never left unmanageable.
      if (toDeactivate.length) {
        for (const { id: chatUserId } of toDeactivate) {
          await autoPromoteAfterDeactivation(req.project.id, chatUserId);
          if (io) {
            io.to(`user:${chatUserId}`).emit("account_deactivated", {
              userId: chatUserId,
            });
            io.to(`project:${req.project.id}`).emit("user_deactivated", {
              userId: chatUserId,
            });
            const sockets = await io.in(`user:${chatUserId}`).fetchSockets();
            for (const s of sockets) s.disconnect(true);
          }
        }
      }
    }

    res.json({ success: true, synced, total: users.length, deactivated, errors });
  }),
);

// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
// 3. SEARCH USERS â€” Only within the same project
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•

// ─── 2c. DELETE USER (server-to-server) ───────────────────────────────────────
// DELETE /api/users/:externalUserId
// Society Management calls this when a user is removed there, so the user is
// reflected as deleted in chat (hidden from the user list, blocked from being
// added to rooms, rejected on a stale token). Auth: X-API-KEY (resolveProject).
// Idempotent — deleting an unknown or already-deleted user is a no-op. This is
// a soft delete: the ChatUser row and its message history are retained so old
// conversations stay readable; re-syncing the same externalUserId reactivates it.

// ─── Auto-promote the earliest active non-admin member to admin in every group
// where the given userId was the sole admin. Called after a user is deactivated
// so groups are never left without someone who can manage them.
// Emits `member_promoted` and `group_updated` to all group members in real-time.
async function autoPromoteAfterDeactivation(projectId, deactivatedUserId) {
  // Find all groups where this user holds the admin role.
  const adminMemberships = await prisma.chatRoomMember.findMany({
    where: {
      userId: deactivatedUserId,
      role: 'admin',
      room: { projectId, isGroup: true },
    },
    select: { roomId: true },
  });

  for (const { roomId } of adminMemberships) {
    // Load all members of this group with their deactivation status.
    const allMembers = await prisma.chatRoomMember.findMany({
      where: { roomId },
      select: {
        userId: true,
        role: true,
        joinedAt: true,
        user: { select: { deletedAt: true } },
      },
    });

    // Check whether any other active admin already exists.
    const otherActiveAdmins = allMembers.filter(
      (m) => m.userId !== deactivatedUserId &&
             m.role === 'admin' &&
             !m.user?.deletedAt,
    );
    if (otherActiveAdmins.length > 0) continue; // group is still covered

    // Pick the earliest active non-admin member (by joinedAt, then userId for
    // determinism) to become the new admin.
    const candidates = allMembers
      .filter(
        (m) => m.userId !== deactivatedUserId &&
               m.role !== 'admin' &&
               !m.user?.deletedAt,
      )
      .sort((a, b) => {
        const dt = new Date(a.joinedAt).getTime() - new Date(b.joinedAt).getTime();
        return dt !== 0 ? dt : (a.userId < b.userId ? -1 : 1);
      });

    if (candidates.length === 0) continue; // nobody left to promote

    const newAdminId = candidates[0].userId;

    await prisma.chatRoomMember.update({
      where: { roomId_userId: { roomId, userId: newAdminId } },
      data: { role: 'admin' },
    });

    // Re-fetch the full room for serialization.
    const updatedRoom = await prisma.chatRoom.findFirst({
      where: { id: roomId },
      include: { members: { include: { user: true } } },
    });
    if (!updatedRoom) continue;

    // Notify all group members in real-time.
    for (const m of updatedRoom.members) {
      const memberRoom = await serializeRoomForUser(updatedRoom, m.userId);
      io.to(`user:${m.userId}`).emit('member_promoted', {
        roomId,
        userId: newAdminId,
        role: 'admin',
        room: memberRoom,
      });
    }
  }
}

app.delete(
  `${API_BASE}/users/:externalUserId`,
  resolveProject,
  asyncHandler(async (req, res) => {
    const externalUserId = String(req.params.externalUserId);
    const chatUser = await prisma.chatUser.findUnique({
      where: {
        projectId_externalUserId: {
          projectId: req.project.id,
          externalUserId,
        },
      },
      select: { id: true, deletedAt: true },
    });
    if (!chatUser) {
      return res.json({ success: true, deleted: false, externalUserId });
    }
    if (!chatUser.deletedAt) {
      await prisma.chatUser.update({
        where: { id: chatUser.id },
        data: { deletedAt: new Date() },
      });
      // Auto-promote a new group admin in every group where this user was the
      // sole admin, so those groups are never left unmanageable.
      await autoPromoteAfterDeactivation(req.project.id, chatUser.id);
      // Kick any active socket connections for this user and notify all
      // project members so their contact/member lists update immediately.
      if (io) {
        io.to(`user:${chatUser.id}`).emit("account_deactivated", {
          userId: chatUser.id,
        });
        io.to(`project:${req.project.id}`).emit("user_deactivated", {
          userId: chatUser.id,
        });
        // Disconnect the user's sockets after the events have been flushed.
        const sockets = await io.in(`user:${chatUser.id}`).fetchSockets();
        for (const s of sockets) s.disconnect(true);
      }
    }
    res.json({ success: true, deleted: true, externalUserId, chatUserId: chatUser.id });
  }),
);

app.get(`${API_BASE}/users/me`, authenticateChatJWT, async (req, res) => {
  try {
    const user = await prisma.chatUser.findUnique({
      where: { id: req.userId },
    });
    if (!user || user.projectId !== req.projectId) {
      return res.status(404).json({ error: "Not found" });
    }
    if (user.deletedAt) {
      return res.status(403).json({ error: "This account has been removed" });
    }
    const { avatarStorageKey, ...publicUser } = user;
    publicUser.avatarUrl = avatarStorageKey
      ? profileAvatarUrl(user.id, avatarStorageKey)
      : normalizeLegacyMediaUrl(user.avatarUrl);
    res.json(publicUser);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get(`${API_BASE}/users`, authenticateChatJWT, async (req, res) => {
  const { excludeId, q } = req.query;
  try {
    const { allowDirectChat, allowGroupChat } = await getProjectPermissions(req.projectId, req);
    if (!allowDirectChat && !allowGroupChat) {
      return res.json([]);
    }
    const where = { projectId: req.projectId, deletedAt: null };
    if (excludeId) where.id = { not: excludeId };
    if (q) where.name = { contains: q, mode: "insensitive" };

    const users = await prisma.chatUser.findMany({
      where,
      orderBy: { name: "asc" },
    });
    res.json(users.map(({ avatarStorageKey, ...user }) => ({
      ...user,
      avatarUrl: avatarStorageKey
        ? profileAvatarUrl(user.id, avatarStorageKey)
        : normalizeLegacyMediaUrl(user.avatarUrl),
    })));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
// 4. ROOMS â€” Scoped by project
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•

// List rooms for a user
app.get(
  `${API_BASE}/users/:userId/rooms`,
  authenticateChatJWT,
  async (req, res) => {
    const { userId } = req.params;
    if (userId !== req.userId) {
      return res
        .status(403)
        .json({ error: "Cannot access another user's rooms" });
    }
    try {
      const { allowDirectChat, allowGroupChat } = await getProjectPermissions(req.projectId, req);
      if (!allowDirectChat && !allowGroupChat) {
        return res.json([]);
      }

      const roomConditions = [];
      if (allowGroupChat) {
        roomConditions.push({ isGroup: true });
      }
      if (allowDirectChat) {
        roomConditions.push(
          { isGroup: false, directStatus: "accepted" },
          { isGroup: false, directStatus: "pending", messages: { some: {} } },
        );
      }

      const rooms = await prisma.chatRoom.findMany({
        where: {
          projectId: req.projectId,
          members: { some: { userId } },
          OR: roomConditions,
        },
        include: { members: { include: { user: true } } },
        orderBy: [
          { lastMessageAt: { sort: "desc", nulls: "last" } },
          { createdAt: "desc" },
        ],
      });
      const out = await Promise.all(
        rooms.map((room) => serializeRoomForUser(room, userId)),
      );
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  },
);

// Create or get direct 1-to-1 room
};
