import { createSlice, createAsyncThunk } from "@reduxjs/toolkit";
import { uploadWithPresignedForm, uploadViaProxy } from "../features/media/upload";
import { setMyAvatarUrl, setUserRole } from "./authSlice";

const API =
  import.meta.env.VITE_API_URL ||
  (import.meta.env.DEV ? "http://localhost:5000" : "");
if (import.meta.env.PROD && !API) {
  throw new Error("VITE_API_URL must be configured for the Chat frontend");
}
const API_BASE = `${API}/api`;
const PAGE_SIZE = 30;
const OUTBOX_KEY = "chat_outbox";

function authHeaders(getState) {
  const token = getState().auth.token;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

// The chat backend keys users by the UUID inside the chat JWT.
function decodeChatUserId(token) {
  try {
    const encoded = token.split(".")[1];
    const base64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const bytes = Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes));
    return payload?.userId || null;
  } catch {
    return null;
  }
}

function currentChatUserId(getState) {
  const t = getState().auth.token;
  return t ? decodeChatUserId(t) : null;
}

function loadOutbox() {
  try {
    const raw = localStorage.getItem(OUTBOX_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function persistOutbox(outbox) {
  try {
    localStorage.setItem(OUTBOX_KEY, JSON.stringify(outbox || []));
  } catch {
    /* ignore */
  }
}

function normalizeMessage(m, currentUserId) {
  const mine = currentUserId != null && m.senderId === currentUserId;
  const readBy = Array.isArray(m.readBy) ? m.readBy : [];
  const recipientCount = Number.isFinite(m.recipientCount)
    ? m.recipientCount
    : 1;
  const isRead = m.readBy
    ? recipientCount > 0 && readBy.length >= recipientCount
    : Boolean(m.isRead);
  return {
    id: m.id,
    clientId: m.clientId || null,
    roomId: m.roomId,
    senderId: m.senderId,
    senderName: m.sender?.name || "",
    text: m.content || "",
    fileUrl: m.fileUrl || null,
    fileType: m.fileType || null,
    fileName: m.fileName || null,
    fileSize: m.fileSize || null,
    // Phase 4: preserve mimeType from server; null for legacy messages (backward compat).
    mimeType: m.mimeType || null,
    groupId: m.groupId || null,
    messageType: m.messageType || "text",
    time: new Date(m.createdAt || Date.now()).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    }),
    createdAt: m.createdAt || new Date().toISOString(),
    mine,
    readBy,
    recipientCount,
    isDeleted: Boolean(m.isDeleted),
    editedAt: m.editedAt || null,
    deliveredAt: m.deliveredAt || null,
    status: mine ? (isRead ? "read" : m.deliveredAt ? "delivered" : "sent") : undefined,
  };
}

// ─── Thunks ─────────────────────────────────────────────────────────────────

export const fetchUsers = createAsyncThunk(
  "chat/fetchUsers",
  async ({ excludeId, q } = {}, { getState, rejectWithValue }) => {
    try {
      const params = new URLSearchParams();
      const me = excludeId || currentChatUserId(getState);
      if (me) params.set("excludeId", me);
      if (q) params.set("q", q);
      const res = await fetch(`${API_BASE}/users?${params}`, {
        headers: authHeaders(getState),
      });
      if (!res.ok) throw new Error("Failed to fetch users");
      return await res.json();
    } catch (err) {
      return rejectWithValue(err.message);
    }
  },
);

export const fetchMyRooms = createAsyncThunk(
  "chat/fetchMyRooms",
  async (_, { getState, rejectWithValue }) => {
    try {
      const me = currentChatUserId(getState);
      if (!me) return rejectWithValue("No chat user id");
      const res = await fetch(`${API_BASE}/users/${me}/rooms`, {
        headers: authHeaders(getState),
      });
      if (!res.ok) throw new Error("Failed to fetch rooms");
      return await res.json();
    } catch (err) {
      return rejectWithValue(err.message);
    }
  },
);

export const fetchChatNotificationSummary = createAsyncThunk(
  "chat/fetchChatNotificationSummary",
  async (_, { getState, rejectWithValue }) => {
    try {
      const res = await fetch(`${API_BASE}/notifications/unread-count`, {
        headers: authHeaders(getState),
      });
      if (!res.ok) throw new Error("Failed to fetch chat notification count");
      return await res.json();
    } catch (err) {
      return rejectWithValue(err.message);
    }
  },
);

export const sendDirectRequest = createAsyncThunk(
  "chat/sendDirectRequest",
  async ({ userId2, content, clientId }, { getState, rejectWithValue }) => {
    try {
      const res = await fetch(`${API_BASE}/rooms/direct/request`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...authHeaders(getState),
        },
        body: JSON.stringify({ userId2, content, clientId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to send message request");
      return { ...data, currentUserId: currentChatUserId(getState) };
    } catch (err) {
      return rejectWithValue(err.message);
    }
  },
);

export const acceptDirectRequest = createAsyncThunk(
  "chat/acceptDirectRequest",
  async ({ roomId }, { getState, rejectWithValue }) => {
    try {
      const res = await fetch(`${API_BASE}/rooms/${roomId}/accept`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...authHeaders(getState),
        },
      });
      const data = await res.json();
      if (!res.ok)
        throw new Error(data.error || "Failed to accept message request");
      return data;
    } catch (err) {
      return rejectWithValue(err.message);
    }
  },
);

export const uploadGroupAvatar = createAsyncThunk(
  "chat/uploadGroupAvatar",
  async ({ file }, { getState, rejectWithValue }) => {
    try {
      if (!file) return rejectWithValue("File is required");
      const presigned = await uploadWithPresignedForm({
        presignUrl: `${API_BASE}/rooms/group/avatar/presign`,
        completeUrl: `${API_BASE}/rooms/group/avatar/complete`,
        file,
        getState,
      });
      if (presigned.mode !== "proxy") return presigned;
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch(`${API_BASE}/rooms/group/avatar`, {
        method: "POST",
        headers: authHeaders(getState),
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to upload group avatar");
      return data;
    } catch (err) {
      return rejectWithValue(err.message);
    }
  },
);

export const fetchSelfProfile = createAsyncThunk(
  "chat/fetchSelfProfile",
  async (_, { getState, dispatch, rejectWithValue }) => {
    try {
      const res = await fetch(`${API_BASE}/users/me`, {
        headers: authHeaders(getState),
      });
      if (!res.ok) throw new Error("Failed to fetch profile");
      const data = await res.json();
      if (data.avatarUrl) dispatch(setMyAvatarUrl(data.avatarUrl));
      // Keep the auth user's role in sync with the server so admin
      // permissions are accurate even for tokens issued before role was
      // added to the JWT payload.
      if (data.role !== undefined) dispatch(setUserRole(data.role));
      return data;
    } catch (err) {
      return rejectWithValue(err.message);
    }
  },
);

export const uploadProfileAvatar = createAsyncThunk(
  "chat/uploadProfileAvatar",
  async ({ file }, { getState, dispatch, rejectWithValue }) => {
    try {
      if (!file) return rejectWithValue("File is required");
      const presigned = await uploadWithPresignedForm({
        presignUrl: `${API_BASE}/users/me/avatar/presign`,
        completeUrl: `${API_BASE}/users/me/avatar/complete`,
        file,
        getState,
      });
      if (presigned.mode !== "proxy") {
        if (presigned.avatarUrl) dispatch(setMyAvatarUrl(presigned.avatarUrl));
        return presigned;
      }
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch(`${API_BASE}/users/me/avatar`, {
        method: "POST",
        headers: authHeaders(getState),
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to upload profile image");
      if (data.avatarUrl) dispatch(setMyAvatarUrl(data.avatarUrl));
      return data;
    } catch (err) {
      return rejectWithValue(err.message);
    }
  },
);

export const createGroup = createAsyncThunk(
  "chat/createGroup",
  async ({ name, memberIds, avatarUrl, description, adminOnlyMessages }, { getState, rejectWithValue }) => {
    try {
      if (!name || !memberIds?.length)
        return rejectWithValue("Name and members required");
      const res = await fetch(`${API_BASE}/rooms/group`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...authHeaders(getState),
        },
        body: JSON.stringify({ name, memberIds, avatarUrl, description, adminOnlyMessages: adminOnlyMessages === true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to create group");
      return data;
    } catch (err) {
      return rejectWithValue(err.message);
    }
  },
);

export const uploadChatFile = createAsyncThunk(
  "chat/uploadChatFile",
  // Phase 3: accept an optional onProgress callback for upload percentage reporting.
  // createAsyncThunk serialises arguments, so we pass onProgress separately via
  // a closure stored on the file object — but that is fragile. Instead we accept
  // it as a plain argument and explicitly skip Redux serialisation warnings by
  // passing a plain function reference.
  async ({ roomId, file, onProgress }, { getState, rejectWithValue }) => {
    try {
      const presigned = await uploadWithPresignedForm({
        presignUrl: `${API_BASE}/rooms/${roomId}/upload-url`,
        completeUrl: `${API_BASE}/rooms/${roomId}/upload-complete`,
        file,
        getState,
        onProgress, // passed through to XHR progress events
      });
      if (presigned.mode !== "proxy") return { roomId, ...presigned };
      const proxyData = await uploadViaProxy({
        proxyUrl: `${API_BASE}/rooms/${roomId}/upload`,
        file,
        getState,
        onProgress,
      });
      return { roomId, ...proxyData };
    } catch (err) {
      return rejectWithValue(err.message);
    }
  },
);

export const fetchMessages = createAsyncThunk(
  "chat/fetchMessages",
  async (roomId, { getState, rejectWithValue }) => {
    try {
      const res = await fetch(
        `${API_BASE}/rooms/${roomId}/messages?limit=${PAGE_SIZE}`,
        { headers: authHeaders(getState) },
      );
      if (!res.ok) throw new Error("Failed to fetch messages");
      const data = await res.json();
      return {
        roomId,
        messages: data.messages || [],
        hasMore: !!data.hasMore,
        nextBefore: data.nextBefore || null,
        currentUserId: currentChatUserId(getState),
      };
    } catch (err) {
      return rejectWithValue(err.message);
    }
  },
);

export const fetchOlderMessages = createAsyncThunk(
  "chat/fetchOlderMessages",
  async (roomId, { getState, rejectWithValue }) => {
    try {
      const before = getState().chat.pagination[roomId]?.nextBefore;
      if (!before)
        return { roomId, messages: [], hasMore: false, nextBefore: null };
      const params = new URLSearchParams({ limit: String(PAGE_SIZE), before });
      const res = await fetch(
        `${API_BASE}/rooms/${roomId}/messages?${params}`,
        {
          headers: authHeaders(getState),
        },
      );
      if (!res.ok) throw new Error("Failed to fetch older messages");
      const data = await res.json();
      return {
        roomId,
        messages: data.messages || [],
        hasMore: !!data.hasMore,
        nextBefore: data.nextBefore || null,
        currentUserId: currentChatUserId(getState),
      };
    } catch (err) {
      return rejectWithValue(err.message);
    }
  },
);

export const leaveGroup = createAsyncThunk(
  "chat/leaveGroup",
  async (roomId, { getState, rejectWithValue }) => {
    try {
      const res = await fetch(`${API_BASE}/rooms/${roomId}/members/me`, {
        method: "DELETE",
        headers: authHeaders(getState),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to leave group");
      return { roomId };
    } catch (err) {
      return rejectWithValue(err.message);
    }
  },
);

export const updateGroupInfo = createAsyncThunk(
  "chat/updateGroupInfo",
  async ({ roomId, name, description, avatarUrl }, { getState, rejectWithValue }) => {
    try {
      const body = {};
      if (name !== undefined) body.name = name;
      if (description !== undefined) body.description = description;
      if (avatarUrl !== undefined) body.avatarUrl = avatarUrl;
      const res = await fetch(`${API_BASE}/rooms/${roomId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...authHeaders(getState) },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to update group");
      return data;
    } catch (err) {
      return rejectWithValue(err.message);
    }
  },
);

export const addGroupMembers = createAsyncThunk(
  "chat/addGroupMembers",
  async ({ roomId, memberIds }, { getState, rejectWithValue }) => {
    try {
      const res = await fetch(`${API_BASE}/rooms/${roomId}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders(getState) },
        body: JSON.stringify({ memberIds }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to add members");
      return data;
    } catch (err) {
      return rejectWithValue(err.message);
    }
  },
);

export const removeGroupMember = createAsyncThunk(
  "chat/removeGroupMember",
  async ({ roomId, userId }, { getState, rejectWithValue }) => {
    try {
      const res = await fetch(`${API_BASE}/rooms/${roomId}/members/${userId}`, {
        method: "DELETE",
        headers: authHeaders(getState),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to remove member");
      return { roomId, userId };
    } catch (err) {
      return rejectWithValue(err.message);
    }
  },
);

export const deleteGroup = createAsyncThunk(
  'chat/deleteGroup',
  async (roomId, { getState, rejectWithValue }) => {
    try {
      const res = await fetch(`${API_BASE}/rooms/${roomId}`, {
        method: 'DELETE',
        headers: authHeaders(getState),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete group');
      return { roomId };
    } catch (err) {
      return rejectWithValue(err.message);
    }
  },
);

export const promoteToAdmin = createAsyncThunk(
  'chat/promoteToAdmin',
  async ({ roomId, userId }, { getState, rejectWithValue }) => {
    try {
      const res = await fetch(`${API_BASE}/rooms/${roomId}/members/${userId}/role`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...authHeaders(getState) },
        body: JSON.stringify({ role: 'admin' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to promote member');
      return data; // full updated room
    } catch (err) {
      return rejectWithValue(err.message);
    }
  },
);

export const blockUser = createAsyncThunk(
  'chat/blockUser',
  async (targetUserId, { getState, rejectWithValue }) => {
    try {
      const res = await fetch(`${API_BASE}/users/${targetUserId}/block`, {
        method: 'POST',
        headers: authHeaders(getState),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to block user');
      return data; // { ok, blockerId, blockedId }
    } catch (err) {
      return rejectWithValue(err.message);
    }
  },
);

export const unblockUser = createAsyncThunk(
  'chat/unblockUser',
  async (targetUserId, { getState, rejectWithValue }) => {
    try {
      const res = await fetch(`${API_BASE}/users/${targetUserId}/block`, {
        method: 'DELETE',
        headers: authHeaders(getState),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to unblock user');
      return data; // { ok, blockerId, blockedId }
    } catch (err) {
      return rejectWithValue(err.message);
    }
  },
);

export const markMessagesRead = createAsyncThunk(
  "chat/markMessagesRead",
  async ({ roomId }, { getState }) => {
    try {
      await fetch(`${API_BASE}/messages/read`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...authHeaders(getState),
        },
        body: JSON.stringify({ roomId }),
      });
    } catch (err) {
      console.error("Failed to mark as read:", err);
    }
    return { roomId };
  },
);

const chatSlice = createSlice({
  name: "chat",
  initialState: {
    contacts: [],
    rooms: [],
    activeRoomId: null,
    selectedContactId: null,
    messages: {},
    pagination: {},
    unreadCounts: {},
    notificationSummary: { unreadMessages: 0, pendingRequests: 0, total: 0 },
    outbox: loadOutbox(),
    lastSeen: {},
    loading: false,
    error: null,
    connected: null, // null = not yet attempted, false = disconnected, true = connected
  },
  reducers: {
    setActiveRoom(state, { payload }) {
      state.activeRoomId = payload?.id ?? null;
      state.selectedContactId = null;
      if (state.activeRoomId) state.unreadCounts[state.activeRoomId] = 0;
    },
    selectContact(state, { payload }) {
      state.activeRoomId = null;
      state.selectedContactId = payload || null;
    },
    appendMessage(state, { payload }) {
      const { roomId, message } = payload;
      if (!roomId || !message) return;
      if (!state.messages[roomId]) state.messages[roomId] = [];
      state.messages[roomId].push({
        ...message,
        status: message.status || "sending",
      });
    },
    queueOutbox(state, { payload }) {
      const { clientId, roomId, text } = payload;
      if (!clientId || !roomId) return;
      if (!state.outbox.some((o) => o.clientId === clientId)) {
        state.outbox.push({ clientId, roomId, text });
        persistOutbox(state.outbox);
      }
    },
    messageSaved(state, { payload }) {
      const { clientId, roomId, message } = payload;
      if (!clientId) return;
      const list = roomId ? state.messages[roomId] : null;
      const target = list?.find((m) => m.clientId === clientId);
      if (target) {
        // Use the server-confirmed status from the ack message if available,
        // so delivered/read are reflected immediately rather than staying "sent"
        if (message) {
          const readBy = Array.isArray(message.readBy) ? message.readBy : [];
          const recipientCount = Number.isFinite(message.recipientCount)
            ? message.recipientCount
            : target.recipientCount ?? 1;
          const isRead = recipientCount > 0 && readBy.length >= recipientCount;

          let newStatus = target.status;
          if (isRead) {
            newStatus = "read";
          } else if (message.deliveredAt || target.status === "delivered") {
            newStatus = "delivered";
          } else if (target.status !== "read" && target.status !== "delivered") {
            newStatus = "sent";
          }

          target.status = newStatus;
          target.deliveredAt = message.deliveredAt || target.deliveredAt || null;
          target.readBy = readBy;
          target.recipientCount = recipientCount;
          if (message.id) target.id = message.id;
          if (message.createdAt) target.createdAt = message.createdAt;
        } else {
          if (target.status !== "read" && target.status !== "delivered") {
            target.status = "sent";
          }
        }
      }
      state.outbox = state.outbox.filter((o) => o.clientId !== clientId);
      persistOutbox(state.outbox);
    },
    messageFailed(state, { payload }) {
      const { clientId } = payload;
      if (!clientId) return;
      let rid = null;
      let body = null;
      for (const [k, list] of Object.entries(state.messages)) {
        const m = list.find((x) => x.clientId === clientId);
        if (m) {
          m.status = "failed";
          rid = k;
          body = m.text;
          break;
        }
      }
      if (rid && !state.outbox.some((o) => o.clientId === clientId)) {
        state.outbox.push({ clientId, roomId: rid, text: body });
      }
      persistOutbox(state.outbox);
    },
    retryingMessage(state, { payload }) {
      const { clientId } = payload;
      for (const list of Object.values(state.messages)) {
        const m = list.find((x) => x.clientId === clientId);
        if (m) {
          m.status = "sending";
          break;
        }
      }
    },
    receiveMessage(state, { payload }) {
      const { roomId, message, currentUserId } = payload;
      const rid = roomId || message?.roomId;
      if (!rid || !message) return;
      const normalized = normalizeMessage(message, currentUserId);
      if (!state.messages[rid]) state.messages[rid] = [];
      const list = state.messages[rid];

      if (normalized.mine && normalized.clientId) {
        const optIdx = list.findIndex(
          (m) => m.clientId && m.clientId === normalized.clientId,
        );
        if (optIdx !== -1) {
          const existing = list[optIdx];
          let finalStatus = normalized.status || "sent";
          if (existing.status === "read" || finalStatus === "read") {
            finalStatus = "read";
          } else if (
            existing.status === "delivered" ||
            finalStatus === "delivered" ||
            existing.deliveredAt ||
            normalized.deliveredAt
          ) {
            finalStatus = "delivered";
          }
          list[optIdx] = {
            ...existing,
            ...normalized,
            // Preserve the optimistic senderName if the server payload didn't include sender
            senderName: normalized.senderName || existing.senderName || "",
            status: finalStatus,
            deliveredAt: normalized.deliveredAt || existing.deliveredAt || null,
          };
          state.outbox = state.outbox.filter(
            (o) => o.clientId !== normalized.clientId,
          );
          persistOutbox(state.outbox);
          return;
        }
      }

      if (list.some((m) => m.id === normalized.id)) return;
      list.push(normalized);

      if (!normalized.mine && state.activeRoomId !== rid) {
        state.unreadCounts[rid] = (state.unreadCounts[rid] || 0) + 1;
      }
    },
    messagesDelivered(state, { payload }) {
      const { roomId, deliveredAt } = payload || {};
      const updateList = (list) => {
        if (!list) return;
        list.forEach((m) => {
          // Only advance forward: sending/sent → delivered.
          // Never downgrade a message that's already delivered or read.
          if (!m.mine || m.status === "delivered" || m.status === "read") return;
          if (m.status === "sending" || m.status === "sent") {
            m.status = "delivered";
            if (deliveredAt) m.deliveredAt = deliveredAt;
          }
        });
      };
      if (roomId && state.messages[roomId]) {
        updateList(state.messages[roomId]);
      } else if (!roomId) {
        Object.values(state.messages).forEach(updateList);
      }
    },
    messagesRead(state, { payload }) {
      const { roomId, readerId, readAt } = payload;
      const list = state.messages[roomId];
      if (!list) return;
      list.forEach((m) => {
        if (!m.mine || !readerId || !readAt) return;
        if (new Date(m.createdAt).getTime() > new Date(readAt).getTime()) return;
        const readers = new Set(m.readBy || []);
        readers.add(readerId);
        m.readBy = [...readers];
        // recipientCount may still be 0/undefined if the message_ack hasn't
        // arrived yet (race condition). Fall back to treating any read event
        // as sufficient to mark "read" when count is unknown (direct chat),
        // or require all recipients when count is known (groups).
        const count = m.recipientCount ?? 0;
        if (count === 0 || readers.size >= count) {
          m.status = "read";
        }
      });
    },
    roomUpdated(state, { payload }) {
      const {
        roomId,
        lastMessagePreview,
        lastMessageAt,
        directStatus,
        requestedById,
      } = payload;
      const idx = state.rooms.findIndex((r) => r.id === roomId);
      if (idx !== -1) {
        const room = state.rooms[idx];
        if (lastMessagePreview !== undefined)
          room.lastMessagePreview = lastMessagePreview;
        if (lastMessageAt !== undefined) room.lastMessageAt = lastMessageAt;
        if (directStatus !== undefined) room.directStatus = directStatus;
        if (requestedById !== undefined) room.requestedById = requestedById;
        state.rooms.splice(idx, 1);
        state.rooms.unshift(room);
      }
    },
    groupCreated(state, { payload }) {
      const room = payload?.room;
      if (!room?.id) return;
      const existingIndex = state.rooms.findIndex((item) => item.id === room.id);
      if (existingIndex === -1) state.rooms.unshift(room);
      else state.rooms[existingIndex] = room;
      state.unreadCounts[room.id] = room.unreadCount || 0;
    },
    groupInfoUpdated(state, { payload }) {
      const room = payload?.room;
      if (!room?.id) return;
      const idx = state.rooms.findIndex((r) => r.id === room.id);
      if (idx !== -1) {
        state.rooms[idx] = { ...state.rooms[idx], ...room };
      } else {
        state.rooms.unshift(room);
      }
    },
    memberRemovedFromGroup(state, { payload }) {
      const { roomId, userId } = payload;
      const idx = state.rooms.findIndex((r) => r.id === roomId);
      if (idx !== -1 && state.rooms[idx].members) {
        state.rooms[idx].members = state.rooms[idx].members.filter(
          (m) => m.userId !== userId
        );
      }
    },
    memberPromotedToAdmin(state, { payload }) {
      // payload: { roomId, userId, role, room }
      // Replace the full room so member roles are in sync
      const room = payload?.room;
      if (!room?.id) return;
      const idx = state.rooms.findIndex((r) => r.id === room.id);
      if (idx !== -1) {
        state.rooms[idx] = { ...state.rooms[idx], ...room };
      }
    },
    // Update blockedByMe / blockedByThem on the direct room when a block/unblock
    // event arrives via socket (user_blocked / user_unblocked).
    roomBlockStatusUpdated(state, { payload }) {
      const { blockerId, blockedId, blocked } = payload;
      // Find the direct room that contains both parties
      const idx = state.rooms.findIndex(
        (r) =>
          !r.isGroup &&
          r.members?.some((m) => m.userId === blockerId) &&
          r.members?.some((m) => m.userId === blockedId),
      );
      if (idx === -1) return;
      const myId = payload.currentUserId;
      if (myId === blockerId) {
        // I am the blocker
        state.rooms[idx].blockedByMe = blocked;
      } else {
        // The other party is the blocker
        state.rooms[idx].blockedByThem = blocked;
      }
    },
    messageEdited(state, { payload }) {
      // payload: { message } — the full updated message from the server
      const msg = payload?.message;
      if (!msg?.id || !msg?.roomId) return;
      const list = state.messages[msg.roomId];
      if (!list) return;
      const idx = list.findIndex((m) => m.id === msg.id);
      if (idx !== -1) {
        list[idx] = {
          ...list[idx],
          text: msg.content || "",
          editedAt: msg.editedAt || null,
        };
      }
    },
    messageDeleted(state, { payload }) {
      // payload: { messageId, roomId }
      const { messageId, roomId } = payload || {};
      if (!messageId || !roomId) return;
      const list = state.messages[roomId];
      if (!list) return;
      const idx = list.findIndex((m) => m.id === messageId);
      if (idx !== -1) {
        list[idx] = {
          ...list[idx],
          isDeleted: true,
          text: "",
          fileUrl: null,
          fileType: null,
          fileName: null,
          fileSize: null,
        };
      }
    },
    messageDeletedForMe(state, { payload }) {
      // "Delete for me" — remove the message entirely from this user's view.
      // Other participants still see it. Persisted server-side so it stays
      // hidden across refreshes.
      const { messageId, roomId } = payload || {};
      if (!messageId || !roomId) return;
      const list = state.messages[roomId];
      if (!list) return;
      state.messages[roomId] = list.filter((m) => m.id !== messageId);
    },
    setConnected(state, { payload }) {
      state.connected = payload;
    },
    setOnlineUsers(state, { payload }) {
      const onlineIds = payload || [];
      state.contacts = state.contacts.map((c) => ({
        ...c,
        online: onlineIds.includes(c.id),
      }));
    },
    userOffline(state, { payload }) {
      const { userId, lastSeenAt } = payload || {};
      if (!userId) return;
      if (lastSeenAt) state.lastSeen[userId] = lastSeenAt;
      const c = state.contacts.find((x) => x.id === userId);
      if (c) {
        c.online = false;
        if (lastSeenAt) c.lastSeenAt = lastSeenAt;
      }
    },
    removeRoom(state, { payload: roomId }) {
      state.rooms = state.rooms.filter((r) => r.id !== roomId);
      if (state.activeRoomId === roomId) state.activeRoomId = null;
      delete state.messages[roomId];
      delete state.pagination[roomId];
      delete state.unreadCounts[roomId];
    },
    // Mark a group as left (removed by admin or via socket event) so the room
    // stays visible in read-only mode with its message history intact.
    markGroupLeft(state, { payload: roomId }) {
      const idx = state.rooms.findIndex((r) => r.id === roomId);
      if (idx !== -1) {
        state.rooms[idx] = { ...state.rooms[idx], leftGroup: true };
      }
    },
    // Remove a deactivated user from the contacts list so they no longer appear
    // in "Add Members" or "Create Group" member pickers. Their existing rooms
    // and messages are unaffected.
    // Also flag any direct room with that user so the send input is disabled.
    userDeactivated(state, { payload: { userId } }) {
      if (!userId) return;
      state.contacts = state.contacts.filter((c) => c.id !== userId);
      state.rooms = state.rooms.map((r) => {
        if (r.isGroup) {
          // Update the member's deletedAt inside every group so GroupInfoDialog
          // immediately shows "Deleted user" and the active member count drops —
          // no page reload needed.
          if (!r.members?.some((m) => m.userId === userId)) return r;
          return {
            ...r,
            members: r.members.map((m) =>
              m.userId === userId
                ? { ...m, user: { ...m.user, deletedAt: new Date().toISOString() } }
                : m,
            ),
          };
        }
        // Mark every direct room where this user is the other party so ChatWindow
        // can disable sending without hiding the room or its history.
        const isOtherParty = r.members?.some((m) => m.userId === userId);
        if (!isOtherParty) return r;
        return { ...r, otherUserDeactivated: true };
      });
    },
    clearChat(state) {
      state.contacts = [];
      state.rooms = [];
      state.activeRoomId = null;
      state.selectedContactId = null;
      state.messages = {};
      state.pagination = {};
      state.unreadCounts = {};
      state.notificationSummary = {
        unreadMessages: 0,
        pendingRequests: 0,
        total: 0,
      };
      state.outbox = [];
      persistOutbox([]);
      state.connected = null;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchUsers.pending, (state) => {
        state.loading = true;
      })
      .addCase(fetchUsers.fulfilled, (state, { payload }) => {
        state.loading = false;
        const list = Array.isArray(payload) ? payload : [];
        state.contacts = list.map((u) => ({
          id: u.id,
          name: u.name,
          email: u.email,
          role: u.role || "member",
          lastSeenAt: u.lastSeenAt,
          avatarUrl: u.avatarUrl || null,
          avatar: (u.name || "?")
            .split(" ")
            .map((w) => w[0])
            .join("")
            .toUpperCase()
            .slice(0, 2),
          online: false,
        }));
        list.forEach((u) => {
          if (u.lastSeenAt) state.lastSeen[u.id] = u.lastSeenAt;
        });
      })
      .addCase(fetchUsers.rejected, (state, { payload }) => {
        state.loading = false;
        state.error = payload;
      });

    builder.addCase(fetchMyRooms.fulfilled, (state, { payload }) => {
      const rooms = payload || [];
      state.rooms = rooms.slice().sort((a, b) => {
        const at = new Date(a.lastMessageAt || a.createdAt).getTime();
        const bt = new Date(b.lastMessageAt || b.createdAt).getTime();
        return bt - at;
      });
      state.unreadCounts = Object.fromEntries(
        rooms.map((room) => [room.id, room.unreadCount || 0]),
      );
    });

    builder.addCase(
      fetchChatNotificationSummary.fulfilled,
      (state, { payload }) => {
        state.notificationSummary = {
          unreadMessages: payload.unreadMessages || 0,
          pendingRequests: payload.pendingRequests || 0,
          total: payload.total || 0,
        };
      },
    );

    builder.addCase(acceptDirectRequest.fulfilled, (state, { payload }) => {
      const existingIndex = state.rooms.findIndex((r) => r.id === payload.id);
      if (existingIndex === -1) state.rooms.unshift(payload);
      else state.rooms[existingIndex] = payload;
    });

    builder.addCase(createGroup.fulfilled, (state, { payload }) => {
      state.activeRoomId = payload.id;
      state.selectedContactId = null;
      if (!state.rooms.some((r) => r.id === payload.id))
        state.rooms.unshift(payload);
    });

    builder.addCase(sendDirectRequest.fulfilled, (state, { payload }) => {
      const { room, message, currentUserId } = payload;
      if (!room?.id || !message) return;
      state.activeRoomId = room.id;
      state.selectedContactId = null;
      const roomIndex = state.rooms.findIndex((item) => item.id === room.id);
      if (roomIndex === -1) state.rooms.unshift(room);
      else state.rooms[roomIndex] = room;
      state.messages[room.id] = [normalizeMessage(message, currentUserId)];
      state.unreadCounts[room.id] = room.unreadCount || 0;
    });

    builder.addCase(fetchMessages.fulfilled, (state, { payload }) => {
      const { roomId, messages, hasMore, nextBefore, currentUserId } = payload;
      state.messages[roomId] = messages.map((m) =>
        normalizeMessage(m, currentUserId),
      );
      state.pagination[roomId] = { hasMore, nextBefore, loadingOlder: false };
      state.unreadCounts[roomId] = 0;
    });

    builder
      .addCase(fetchOlderMessages.pending, (state, { meta }) => {
        const roomId = meta.arg;
        if (state.pagination[roomId])
          state.pagination[roomId].loadingOlder = true;
      })
      .addCase(fetchOlderMessages.fulfilled, (state, { payload }) => {
        const { roomId, messages, hasMore, nextBefore, currentUserId } =
          payload;
        const older = messages.map((m) => normalizeMessage(m, currentUserId));
        const existing = state.messages[roomId] || [];
        const existingIds = new Set(existing.map((m) => m.id));
        state.messages[roomId] = [
          ...older.filter((m) => !existingIds.has(m.id)),
          ...existing,
        ];
        state.pagination[roomId] = { hasMore, nextBefore, loadingOlder: false };
      })
      .addCase(fetchOlderMessages.rejected, (state, { meta }) => {
        const roomId = meta.arg;
        if (state.pagination[roomId])
          state.pagination[roomId].loadingOlder = false;
      });

    // Immediately reflect block/unblock in Redux so the UI updates without
    // waiting for the socket event (which may be delayed or missed).
    builder
      .addCase(blockUser.fulfilled, (state, { meta }) => {
        const targetUserId = meta.arg;
        const idx = state.rooms.findIndex(
          (r) => !r.isGroup && r.members?.some((m) => m.userId === targetUserId),
        );
        if (idx !== -1) state.rooms[idx].blockedByMe = true;
      })
      .addCase(unblockUser.fulfilled, (state, { meta }) => {
        const targetUserId = meta.arg;
        const idx = state.rooms.findIndex(
          (r) => !r.isGroup && r.members?.some((m) => m.userId === targetUserId),
        );
        if (idx !== -1) state.rooms[idx].blockedByMe = false;
      });

    builder.addCase(markMessagesRead.fulfilled, (state, { payload }) => {
      const { roomId } = payload;
      state.unreadCounts[roomId] = 0;
    });

    builder.addCase(leaveGroup.fulfilled, (state, { payload }) => {
      const { roomId } = payload;
      // Keep the room in state so the user can still read previous messages,
      // but mark it as left so ChatWindow shows a read-only banner.
      const idx = state.rooms.findIndex((r) => r.id === roomId);
      if (idx !== -1) {
        state.rooms[idx] = { ...state.rooms[idx], leftGroup: true };
      }
    });

    builder.addCase(updateGroupInfo.fulfilled, (state, { payload }) => {
      if (!payload?.id) return;
      const idx = state.rooms.findIndex((r) => r.id === payload.id);
      if (idx !== -1) state.rooms[idx] = { ...state.rooms[idx], ...payload };
    });

    builder.addCase(addGroupMembers.fulfilled, (state, { payload }) => {
      if (!payload?.id) return;
      const idx = state.rooms.findIndex((r) => r.id === payload.id);
      if (idx !== -1) state.rooms[idx] = { ...state.rooms[idx], ...payload };
    });

    builder.addCase(removeGroupMember.fulfilled, (state, { payload }) => {
      const { roomId, userId } = payload;
      const idx = state.rooms.findIndex((r) => r.id === roomId);
      if (idx !== -1 && state.rooms[idx].members) {
        state.rooms[idx].members = state.rooms[idx].members.filter(
          (m) => m.userId !== userId
        );
      }
    });

    builder.addCase(deleteGroup.fulfilled, (state, { payload }) => {
      const { roomId } = payload;
      state.rooms = state.rooms.filter((r) => r.id !== roomId);
      if (state.activeRoomId === roomId) state.activeRoomId = null;
    });
  },
});

export const {
  setActiveRoom,
  selectContact,
  appendMessage,
  queueOutbox,
  messageSaved,
  messageFailed,
  retryingMessage,
  receiveMessage,
  messagesDelivered,
  messagesRead,
  roomUpdated,
  groupCreated,
  groupInfoUpdated,
  memberRemovedFromGroup,
  memberPromotedToAdmin,
  messageEdited,
  messageDeleted,
  messageDeletedForMe,
  setConnected,
  setOnlineUsers,
  userOffline,
  removeRoom,
  markGroupLeft,
  clearChat,
  roomBlockStatusUpdated,
  userDeactivated,
} = chatSlice.actions;

export default chatSlice.reducer;
