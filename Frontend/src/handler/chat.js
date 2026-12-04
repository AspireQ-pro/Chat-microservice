import { useEffect, useRef, useState, useCallback } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useTheme, useMediaQuery } from "@mui/material";
import getSocket, { connectSocket } from "@/services/socket";
import { publishChatNotificationSummary } from "@/services/notifications";
import {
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
  messageEdited,
  messageDeleted,
  messageDeletedForMe,
  setConnected,
  setOnlineUsers,
  userDeactivated,
  userOffline,
  removeRoom,
  markGroupLeft,
  fetchUsers,
  fetchMyRooms,
  fetchChatNotificationSummary,
  sendDirectRequest,
  uploadChatFile,
  acceptDirectRequest,
  fetchMessages,
  fetchOlderMessages,
  createGroup,
  markMessagesRead,
  memberPromotedToAdmin,
  roomBlockStatusUpdated,
  blockUser,
  unblockUser,
} from "@/provider/chatSlice";

const API =
  import.meta.env.VITE_API_URL ||
  (import.meta.env.DEV ? "http://localhost:5000" : "");
const API_BASE = `${API}/api`;

export const ROLE_COLOR = {
  member: { bgcolor: "#e3f2fd", color: "#1565c0" },
  security: { bgcolor: "#fce4ec", color: "#c62828" },
  admin: { bgcolor: "#e8f5e9", color: "#2e7d32" },
};

function decodeChatUserId(token) {
  try {
    const payload = token.split(".")[1];
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const bytes = Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes))?.userId || null;
  } catch {
    return null;
  }
}

function formatLastSeen(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const diff = Math.floor((Date.now() - d.getTime()) / 1000);
  if (diff < 60) return "Last seen just now";
  if (diff < 3600) return `Last seen ${Math.floor(diff / 60)}m ago`;
  const day = String(d.getDate()).padStart(2, "0");
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const year = d.getFullYear();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return `Last seen ${day}/${month}/${year}, ${time}`;
}

let clientMsgSeq = 0;
function makeClientId() {
  clientMsgSeq += 1;
  return `c-${Date.now()}-${clientMsgSeq}`;
}

function findDirectRoom(rooms, contactId, currentUserId) {
  return rooms.find(
    (room) =>
      !room.isGroup &&
      room.members?.some((member) => member.userId === contactId) &&
      room.members?.some((member) => member.userId === currentUserId),
  );
}

export function useChatHandler() {
  const dispatch = useDispatch();
  const theme = useTheme();
  // useMediaQuery reads window.innerWidth of the iframe's own window, which is
  // correct when embedded. The breakpoint must match what ContactPanel /
  // ChatWindow consider "mobile" — anything narrower than the panel (300px) +
  // a minimum chat window width (~340px) = ~640px.
  // Using "sm" (600px) so a narrow iframe is treated as mobile even when the
  // outer dashboard page is wide. "md" (900px) was too high — it caused the
  // side-by-side two-panel layout to render in a 390px wide iframe.
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));

  const currentUser = useSelector((s) => s.auth.user);
  const authToken = useSelector((s) => s.auth.token);
  const activeRoomId = useSelector((s) => s.chat.activeRoomId);
  const selectedContactId = useSelector((s) => s.chat.selectedContactId);
  const allMessages = useSelector((s) => s.chat.messages);
  const contacts = useSelector((s) => s.chat.contacts);
  const rooms = useSelector((s) => s.chat.rooms);
  const unreadCounts = useSelector((s) => s.chat.unreadCounts);
  const notificationSummary = useSelector((s) => s.chat.notificationSummary);
  const pagination = useSelector((s) => s.chat.pagination);
  const outbox = useSelector((s) => s.chat.outbox);
  const lastSeen = useSelector((s) => s.chat.lastSeen);
  const socketConnected = useSelector((s) => s.chat.connected);

  const chatUserId = authToken ? decodeChatUserId(authToken) : null;

  useEffect(() => {
    publishChatNotificationSummary(notificationSummary);
  }, [
    notificationSummary.total,
    notificationSummary.unreadMessages,
    notificationSummary.pendingRequests,
  ]);

  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");
  const [showPanel, setShowPanel] = useState(true);

  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [groupName, setGroupName] = useState("");
  const [groupMemberIds, setGroupMemberIds] = useState([]);
  const [groupCreating, setGroupCreating] = useState(false);
  const [groupError, setGroupError] = useState("");
  const [sendError, setSendError] = useState("");
  const [sendingFirstMessage, setSendingFirstMessage] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);
  // Phase 3: track S3 upload progress (0–100 %). null = not uploading.
  const [uploadProgress, setUploadProgress] = useState(null);

  const searchTimer = useRef(null);
  const messagesEndRef = useRef(null);
  const messagesContainerRef = useRef(null);
  const activeRoomIdRef = useRef(null);
  const selectedContactIdRef = useRef(selectedContactId);
  const prevScrollHeightRef = useRef(0);
  const outboxRef = useRef(outbox);
  const paginationRef = useRef(pagination);

  useEffect(() => {
    outboxRef.current = outbox;
  }, [outbox]);
  useEffect(() => {
    paginationRef.current = pagination;
  }, [pagination]);
  useEffect(() => {
    activeRoomIdRef.current = activeRoomId;
  }, [activeRoomId]);
  useEffect(() => {
    selectedContactIdRef.current = selectedContactId;
  }, [selectedContactId]);

  const activeRoom = rooms.find((r) => r.id === activeRoomId) ?? null;

  useEffect(() => {
    if (currentUser?.allowDirectChat === false) {
      if (selectedContactId) dispatch(selectContact(null));
      if (activeRoom && !activeRoom.isGroup) dispatch(setActiveRoom(null));
    }
    if (currentUser?.allowGroupChat === false) {
      if (activeRoom?.isGroup) dispatch(setActiveRoom(null));
    }
  }, [currentUser?.allowDirectChat, currentUser?.allowGroupChat, activeRoom, selectedContactId, dispatch]);

  // Build a contact-shaped object for users who have a direct room but are no
  // longer in state.contacts (i.e. deleted from the society). Their rooms and
  // history must still be visible; they just can't receive new messages.
  const contactIds = new Set(contacts.map((c) => c.id));
  const ghostContacts = rooms
    .filter((r) => !r.isGroup)
    .flatMap((r) => {
      const other = r.members?.find((m) => m.userId !== chatUserId);
      if (!other || contactIds.has(other.userId)) return [];
      const u = other.user || {};
      const name = u.name || other.userId;
      return [{
        id: other.userId,
        name,
        email: u.email || null,
        role: u.role || "member",
        lastSeenAt: u.lastSeenAt || null,
        avatarUrl: u.avatarUrl || null,
        avatar: name.split(" ").map((w) => w[0]).join("").toUpperCase().slice(0, 2),
        online: false,
        isDeactivated: true,
      }];
    })
    // deduplicate — one user could theoretically have multiple rooms
    .filter((g, i, arr) => arr.findIndex((x) => x.id === g.id) === i);

  const allContacts = [...contacts, ...ghostContacts];

  const activeContact = (() => {
    if (!activeRoom) {
      return allContacts.find((contact) => contact.id === selectedContactId) ?? null;
    }
    if (activeRoom.isGroup) {
      return {
        id: activeRoom.id,
        name: activeRoom.name,
        avatar: activeRoom.name?.slice(0, 2).toUpperCase() || "GR",
        avatarUrl: activeRoom.avatarUrl || null,
        description: activeRoom.description || null,
        online: false,
        isGroup: true,
      };
    }
    const partnerMember = activeRoom.members?.find(
      (m) => m.userId !== chatUserId,
    );
    const partner = allContacts.find((c) => c.id === partnerMember?.userId);
    return partner ?? null;
  })();

  const rawMessages = activeRoomId ? allMessages[activeRoomId] || [] : [];
  const messages = rawMessages;
  const activePagination = activeRoomId ? pagination[activeRoomId] : null;

  const filteredContacts = allContacts
    .filter((contact) =>
      (contact.name || "").toLowerCase().includes(search.toLowerCase()),
    )
    .slice()
    .sort((a, b) => {
      const roomA = findDirectRoom(rooms, a.id, chatUserId);
      const roomB = findDirectRoom(rooms, b.id, chatUserId);
      const unreadA = roomA ? unreadCounts[roomA.id] || 0 : 0;
      const unreadB = roomB ? unreadCounts[roomB.id] || 0 : 0;

      if (unreadA !== unreadB) return unreadB - unreadA;

      const activityA = new Date(roomA?.lastMessageAt || 0).getTime();
      const activityB = new Date(roomB?.lastMessageAt || 0).getTime();
      if (activityA !== activityB) return activityB - activityA;
      return (a.name || "").localeCompare(b.name || "");
    });

  const headerStatus = (() => {
    if (!activeContact) return "";
    if (activeContact.isGroup) {
      const activeMemberCount = activeRoom?.members?.filter((m) => !m.user?.deletedAt).length ?? 0;
      return `${activeMemberCount} member${activeMemberCount !== 1 ? 's' : ''}`;
    }
    if (activeContact.online) return "Online";
    const seen = lastSeen[activeContact.id] || activeContact.lastSeenAt;
    return formatLastSeen(seen) || "Offline";
  })();

  // ── Connect socket + load users/rooms ──
  useEffect(() => {
    if (!currentUser?.id || !authToken) return;
    const socket =
      authToken !== "dev-mock-token" ? connectSocket(authToken) : null;

    // Initial data load — fetch once on mount, not again on socket connect.
    dispatch(fetchUsers({}));
    dispatch(fetchMyRooms());
    dispatch(fetchChatNotificationSummary());

    if (!socket) return;

    const myChatId = decodeChatUserId(authToken);

    const onConnect = () => {
      dispatch(setConnected(true));
      socket.emit("get_online_users");
      // Do NOT re-fetch rooms/notifications here — already done above on mount.
      // Only re-fetch if we were previously disconnected (reconnect scenario).
      const openRoom = activeRoomIdRef.current;
      if (openRoom) {
        socket.emit("join_room", openRoom);
        dispatch(fetchMessages(openRoom));
        socket.emit("messages_read", { roomId: openRoom });
      }
      // Flush queued (offline) messages.
      (outboxRef.current || []).forEach((o) => {
        socket.emit("send_message", {
          roomId: o.roomId,
          content: o.text,
          clientId: o.clientId,
        });
      });
    };

    // Track whether this is a reconnect (not the first connect).
    let connectedOnce = false;
    const onConnectWithReconnect = () => {
      if (connectedOnce) {
        // Reconnect — refresh data that may have changed while offline.
        dispatch(fetchMyRooms());
        dispatch(fetchChatNotificationSummary());
      }
      connectedOnce = true;
      onConnect();
    };
    const onDisconnect = () => dispatch(setConnected(false));
    const onOnline = (ids) => dispatch(setOnlineUsers(ids || []));
    const onOffline = (p) => dispatch(userOffline(p || {}));
    const onNewMessage = (message) => {
      const rid = message?.roomId;
      const mine = myChatId && message?.senderId === myChatId;
      if (mine && !message?.clientId) return;
      dispatch(
        receiveMessage({ roomId: rid, message, currentUserId: myChatId }),
      );
      dispatch(fetchChatNotificationSummary());
      if (mine) return;
      socket.emit("message_delivered", { roomId: rid });
      if (activeRoomIdRef.current === rid)
        socket.emit("messages_read", { roomId: rid });
    };
    const onAck = (p) => {
      if (!p) return;
      if (p.status === "saved")
        dispatch(
          messageSaved({ clientId: p.clientId, roomId: p.message?.roomId, message: p.message }),
        );
      else if (p.status === "failed")
        dispatch(messageFailed({ clientId: p.clientId }));
    };
    const onDelivered = (p) => dispatch(messagesDelivered(p || {}));
    const onRead = (p) => {
      dispatch(messagesRead(p || {}));
      dispatch(fetchChatNotificationSummary());
    };
    const onRoomUpd = (p) => {
      // Update local state directly from the socket payload — avoid a full
      // fetchMyRooms() network round-trip on every message/room event.
      dispatch(roomUpdated(p || {}));
      dispatch(fetchChatNotificationSummary());

      // Acknowledge delivery if this room update includes a message from another user
      if (p?.roomId && p?.message && myChatId && p.message.senderId !== myChatId) {
        socket.emit("message_delivered", { roomId: p.roomId });
      }

      // Only fetch rooms from server when the direct-chat request status
      // changes (pending → accepted), so the UI can show the new room.
      if (p?.directStatus === "pending" && p?.requestedById !== myChatId && selectedContactIdRef.current) {
        dispatch(fetchMyRooms())
          .unwrap()
          .then((updatedRooms) => {
            const requestRoom = updatedRooms.find((room) => room.id === p.roomId);
            const otherMember = requestRoom?.members?.find(
              (member) => member.userId !== myChatId,
            );
            if (otherMember?.userId === selectedContactIdRef.current) {
              dispatch(setActiveRoom(requestRoom));
            }
          })
          .catch(() => {});
      }
    };
    const onGroupCreated = (p) => dispatch(groupCreated(p || {}));
    const onGroupUpdated = (p) => dispatch(groupInfoUpdated(p || {}));
    const onMemberRemoved = (p) => {
      if (!p?.roomId || !p?.userId) return;
      // If we are the one removed, keep the room visible in read-only mode
      // so the user can still read previous messages.
      if (p.userId === myChatId) {
        dispatch(markGroupLeft(p.roomId));
      } else {
        dispatch(memberRemovedFromGroup(p));
      }
    };
    // member_left fires when someone voluntarily exits the group.
    // Treat it the same as member_removed from the remaining members' perspective.
    const onMemberLeft = (p) => {
      if (!p?.roomId || !p?.userId) return;
      dispatch(memberRemovedFromGroup(p));
    };
    const onMemberPromoted = (p) => {
      if (!p?.roomId || !p?.userId) return;
      dispatch(memberPromotedToAdmin(p));
    };
    const onUserBlocked = (p) => {
      if (!p?.blockerId || !p?.blockedId) return;
      dispatch(roomBlockStatusUpdated({ ...p, blocked: true, currentUserId: myChatId }));
    };
    const onUserUnblocked = (p) => {
      if (!p?.blockerId || !p?.blockedId) return;
      dispatch(roomBlockStatusUpdated({ ...p, blocked: false, currentUserId: myChatId }));
    };
    const onMessageEdited = (p) => {
      if (!p?.message) return;
      dispatch(messageEdited(p));
    };
    const onMessageDeleted = (p) => {
      if (!p?.messageId) return;
      dispatch(messageDeleted(p));
    };
    const onMessageDeletedForMe = (p) => {
      if (!p?.messageId) return;
      dispatch(messageDeletedForMe(p));
    };
    const onUserDeactivated = (p) => {
      if (!p?.userId) return;
      dispatch(userDeactivated(p));
    };

    socket.on("connect", onConnectWithReconnect);
    socket.on("disconnect", onDisconnect);
    socket.on("online_users", onOnline);
    socket.on("user_offline", onOffline);
    socket.on("new_message", onNewMessage);
    socket.on("message_ack", onAck);
    socket.on("messages_delivered", onDelivered);
    socket.on("messages_read", onRead);
    socket.on("room_updated", onRoomUpd);
    socket.on("group_created", onGroupCreated);
    socket.on("group_updated", onGroupUpdated);
    socket.on("member_removed", onMemberRemoved);
    socket.on("member_left", onMemberLeft);
    socket.on("member_promoted", onMemberPromoted);
    socket.on("user_blocked", onUserBlocked);
    socket.on("user_unblocked", onUserUnblocked);
    socket.on("message_edited", onMessageEdited);
    socket.on("message_deleted", onMessageDeleted);
    socket.on("message_deleted_for_me", onMessageDeletedForMe);
    socket.on("user_deactivated", onUserDeactivated);

    if (socket.connected) onConnectWithReconnect();

    return () => {
      socket.off("connect", onConnectWithReconnect);
      socket.off("disconnect", onDisconnect);
      socket.off("online_users", onOnline);
      socket.off("user_offline", onOffline);
      socket.off("new_message", onNewMessage);
      socket.off("message_ack", onAck);
      socket.off("messages_delivered", onDelivered);
      socket.off("messages_read", onRead);
      socket.off("room_updated", onRoomUpd);
      socket.off("group_created", onGroupCreated);
      socket.off("group_updated", onGroupUpdated);
      socket.off("member_removed", onMemberRemoved);
      socket.off("member_left", onMemberLeft);
      socket.off("member_promoted", onMemberPromoted);
      socket.off("user_blocked", onUserBlocked);
      socket.off("user_unblocked", onUserUnblocked);
      socket.off("message_edited", onMessageEdited);
      socket.off("message_deleted", onMessageDeleted);
      socket.off("message_deleted_for_me", onMessageDeletedForMe);
      socket.off("user_deactivated", onUserDeactivated);
    };
  }, [dispatch, currentUser?.id, authToken]);

  // ── Search with debounce ──
  useEffect(() => {
    if (!currentUser?.id) return;
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      dispatch(fetchUsers({ q: search || undefined }));
    }, 300);
    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    };
  }, [dispatch, search, currentUser?.id]);

  // ── Join room + history + mark read on active room change ──
  useEffect(() => {
    if (!activeRoomId) return;
    const socket = getSocket();
    if (socket) {
      socket.emit("join_room", activeRoomId);
      socket.emit("messages_read", { roomId: activeRoomId });
    }
    dispatch(fetchMessages(activeRoomId));
    dispatch(markMessagesRead({ roomId: activeRoomId }));
  }, [dispatch, activeRoomId]);

  // ── Polling fallback when socket is disconnected ──
  // Ensures messages and room list stay fresh even if the WebSocket
  // connection fails (e.g. network issue, token mismatch, proxy blocking WS).
  // A 6-second startup delay gives the socket time to establish before the
  // first poll fires, avoiding redundant requests on a healthy connection.
  useEffect(() => {
    if (!currentUser?.id || !authToken || authToken === "dev-mock-token") return;
    const POLL_INTERVAL = 5000;
    const STARTUP_DELAY = 6000; // wait longer than one poll cycle before starting

    const startPolling = () => {
      const timer = setInterval(() => {
        const socket = getSocket();
        if (socket?.connected) return; // socket is healthy — skip this tick
        dispatch(fetchMyRooms());
        dispatch(fetchChatNotificationSummary());
        // Only refresh messages if the user isn't browsing older history —
        // fetchMessages replaces the current page and resets pagination,
        // which would disrupt scroll position while reading past messages.
        const rid = activeRoomIdRef.current;
        if (rid) {
          const page = paginationRef.current?.[rid];
          const hasScrolledIntoHistory = page?.nextBefore != null;
          if (!hasScrolledIntoHistory) {
            dispatch(fetchMessages(rid));
          }
        }
      }, POLL_INTERVAL);
      return timer;
    };

    let timer;
    const startup = setTimeout(() => {
      timer = startPolling();
    }, STARTUP_DELAY);

    return () => {
      clearTimeout(startup);
      if (timer) clearInterval(timer);
    };
  }, [dispatch, currentUser?.id, authToken]);

  // ── Auto-scroll (not while loading older) ──
  useEffect(() => {
    if (activePagination?.loadingOlder) return;
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, activePagination?.loadingOlder]);

  // ── Preserve scroll after prepending older ──
  useEffect(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    if (prevScrollHeightRef.current) {
      const diff = el.scrollHeight - prevScrollHeightRef.current;
      if (diff > 0) el.scrollTop = diff;
      prevScrollHeightRef.current = 0;
    }
  }, [messages]);

  const handleMessagesScroll = useCallback(
    (e) => {
      const el = e.currentTarget;
      if (el.scrollTop > 40) return;
      const p = activeRoomId ? pagination[activeRoomId] : null;
      if (!p || !p.hasMore || p.loadingOlder) return;
      prevScrollHeightRef.current = el.scrollHeight;
      dispatch(fetchOlderMessages(activeRoomId));
    },
    [dispatch, activeRoomId, pagination],
  );

  const handleSend = useCallback(async () => {
    const text = input.trim();
    if (!text) return;
    if (!activeRoomId && selectedContactId) {
      if (currentUser?.allowDirectChat === false) {
        setSendError("Individual chat is not enabled for this project.");
        return;
      }
      if (sendingFirstMessage) return;
      setSendingFirstMessage(true);
      setSendError("");
      try {
        await dispatch(
          sendDirectRequest({
            userId2: selectedContactId,
            content: text,
            clientId: makeClientId(),
          }),
        ).unwrap();
        setInput("");
      } catch (err) {
        setSendError(err || "Could not send the message request. Try again.");
      } finally {
        setSendingFirstMessage(false);
      }
      return;
    }
    if (!activeRoomId) return;
    if (activeRoom?.isGroup && currentUser?.allowGroupChat === false) {
      setSendError("Group chat is not enabled for this project.");
      return;
    }
    if (activeRoom && !activeRoom.isGroup && currentUser?.allowDirectChat === false) {
      setSendError("Individual chat is not enabled for this project.");
      return;
    }
    setSendError("");
    const clientId = makeClientId();
    const socket = getSocket();
    const online = !!(socket && socket.connected);

    dispatch(
      appendMessage({
        roomId: activeRoomId,
        message: {
          id: `optimistic-${clientId}`,
          clientId,
          roomId: activeRoomId,
          senderId: chatUserId,
          senderName: currentUser?.name || "",
          text,
          time: new Date().toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          }),
          createdAt: new Date().toISOString(),
          mine: true,
          status: online ? "sent" : "sending",
        },
      }),
    );

    if (online) {
      socket.emit("send_message", {
        roomId: activeRoomId,
        content: text,
        clientId,
      });
    } else {
      dispatch(queueOutbox({ clientId, roomId: activeRoomId, text }));
    }
    setInput("");
  }, [
    dispatch,
    input,
    activeRoomId,
    selectedContactId,
    sendingFirstMessage,
    chatUserId,
    currentUser?.name,
  ]);

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleRetryMessage = useCallback(
    (message) => {
      if (!message?.clientId) return;
      const socket = getSocket();
      if (socket && socket.connected) {
        dispatch(retryingMessage({ clientId: message.clientId }));
        socket.emit("send_message", {
          roomId: message.roomId,
          content: message.text || undefined,
          fileUrl: message.fileUrl || undefined,
          fileType: message.fileType || undefined,
          // Phase 1 fix: preserve all attachment metadata on retry so the
          // DB record is created with the correct fileName, fileSize and mimeType.
          fileName: message.fileUrl ? (message.fileName || undefined) : undefined,
          fileSize: message.fileUrl ? (message.fileSize || undefined) : undefined,
          mimeType: message.fileUrl ? (message.mimeType || undefined) : undefined,
          clientId: message.clientId,
        });
      } else {
        if (message.fileUrl) {
          setSendError("Reconnect to Chat before retrying this attachment.");
          return;
        }
        dispatch(retryingMessage({ clientId: message.clientId }));
        dispatch(
          queueOutbox({
            clientId: message.clientId,
            roomId: message.roomId,
            text: message.text,
          }),
        );
      }
    },
    [dispatch],
  );

  const handleUploadFiles = useCallback(async (files) => {
    // Accept a single File, a FileList, or an array of Files
    const fileArray = files instanceof FileList
      ? Array.from(files)
      : Array.isArray(files)
        ? files
        : files ? [files] : [];

    if (!fileArray.length || !activeRoomId) return;
    if (activeRoom?.isGroup && currentUser?.allowGroupChat === false) {
      setSendError("Group chat is not enabled for this project.");
      return;
    }
    if (activeRoom && !activeRoom.isGroup && currentUser?.allowDirectChat === false) {
      setSendError("Individual chat is not enabled for this project.");
      return;
    }
    const socket = getSocket();
    if (!socket?.connected) {
      setSendError("Connect to Chat before sending an attachment.");
      return;
    }

    const IMAGE_LIMIT = 7 * 1024 * 1024;
    const VIDEO_LIMIT = 30 * 1024 * 1024;

    // Validate all files up front before starting any upload
    for (const file of fileArray) {
      const mime = file.type || "";
      if (mime.startsWith("image/") && file.size > IMAGE_LIMIT) {
        setSendError(`"${file.name}" exceeds the 7 MB image limit.`);
        return;
      }
      if (mime.startsWith("video/") && file.size > VIDEO_LIMIT) {
        setSendError(`"${file.name}" exceeds the 30 MB video limit.`);
        return;
      }
    }

    setSendError("");
    setUploadingFile(true);

    // For multi-file batches, all messages share one groupId so the UI can
    // render them as a single media album bubble.
    const batchGroupId = fileArray.length > 1 ? `grp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` : null;

    // Upload files one after another so the socket isn't flooded
    for (const file of fileArray) {
      setUploadProgress(0);
      try {
        const uploaded = await dispatch(
          uploadChatFile({
            roomId: activeRoomId,
            file,
            onProgress: (pct) => setUploadProgress(pct),
          }),
        ).unwrap();
        const clientId = makeClientId();
        const mimeType = uploaded.mimeType || file.type || "application/octet-stream";
        dispatch(
          appendMessage({
            roomId: activeRoomId,
            message: {
              id: `optimistic-${clientId}`,
              clientId,
              roomId: activeRoomId,
              senderId: chatUserId,
              senderName: currentUser?.name || "",
              text: "",
              fileUrl: uploaded.fileUrl,
              fileType: uploaded.fileType,
              fileName: uploaded.fileName || file.name || null,
              fileSize: uploaded.fileSize || file.size || null,
              mimeType,
              groupId: batchGroupId,
              messageType: uploaded.fileType === "image" ? "image" : uploaded.fileType === "audio" ? "audio" : uploaded.fileType === "video" ? "video" : "file",
              time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
              createdAt: new Date().toISOString(),
              mine: true,
              status: "sending",
            },
          }),
        );
        socket.emit("send_message", {
          roomId: activeRoomId,
          fileUrl: uploaded.fileUrl,
          fileType: uploaded.fileType,
          fileName: uploaded.fileName || file.name || null,
          fileSize: uploaded.fileSize || file.size || null,
          mimeType,
          groupId: batchGroupId,
          clientId,
        });
      } catch (err) {
        setSendError(err || `Failed to upload "${file.name}". Try again.`);
        break; // stop remaining uploads on first error
      }
    }

    setUploadingFile(false);
    setUploadProgress(null);
  }, [dispatch, activeRoomId, chatUserId, currentUser?.name, activeRoom, currentUser?.allowGroupChat, currentUser?.allowDirectChat]);

  const handleSelectContact = useCallback(
    (contactId) => {
      if (currentUser?.allowDirectChat === false) return;
      const room = findDirectRoom(rooms, contactId, chatUserId);
      setSendError("");
      if (room) dispatch(setActiveRoom(room));
      else dispatch(selectContact(contactId));
      if (isMobile) setShowPanel(false);
    },
    [dispatch, rooms, chatUserId, isMobile, currentUser?.allowDirectChat],
  );

  const handleSelectRoom = useCallback(
    (room) => {
      if (room?.isGroup && currentUser?.allowGroupChat === false) return;
      if (room && !room.isGroup && currentUser?.allowDirectChat === false) return;
      dispatch(setActiveRoom(room));
      if (isMobile) setShowPanel(false);
    },
    [dispatch, isMobile, currentUser?.allowGroupChat, currentUser?.allowDirectChat],
  );

  const getLastMessage = useCallback(
    (contactId) => {
      const room = findDirectRoom(rooms, contactId, chatUserId);
      if (room?.directStatus === "pending" && !room.lastMessagePreview) {
        return room.requestedById === chatUserId
          ? "Waiting for acceptance"
          : "Message request";
      }
      return room?.lastMessagePreview || null;
    },
    [rooms, chatUserId],
  );

  const handleAcceptRequest = useCallback(() => {
    if (activeRoomId) dispatch(acceptDirectRequest({ roomId: activeRoomId }));
  }, [dispatch, activeRoomId]);

  const getUnreadCount = useCallback(
    (contactId) => {
      const room = findDirectRoom(rooms, contactId, chatUserId);
      return room ? unreadCounts[room.id] || 0 : 0;
    },
    [rooms, unreadCounts, chatUserId],
  );

  const openGroupDialog = useCallback(() => {
    if (currentUser?.allowGroupChat === false) return;
    setGroupName("");
    setGroupMemberIds([]);
    setGroupError("");
    setGroupDialogOpen(true);
  }, [currentUser?.allowGroupChat]);
  const closeGroupDialog = useCallback(() => {
    setGroupDialogOpen(false);
    setGroupName("");
    setGroupMemberIds([]);
    setGroupError("");
  }, []);
  const toggleGroupMember = useCallback((id) => {
    setGroupMemberIds((prev) =>
      prev.includes(id) ? prev.filter((m) => m !== id) : [...prev, id],
    );
  }, []);
  const handleCreateGroup = useCallback(
    async (payload) => {
      if (currentUser?.allowGroupChat === false) {
        setGroupError("Group chat is not enabled for this project.");
        return;
      }
      const name = (payload?.name !== undefined ? payload.name : groupName).trim();
      const memberIds = payload?.memberIds || groupMemberIds;
      const avatarUrl = payload?.avatarUrl || null;
      const description = payload?.description || null;
      const adminOnlyMessages = payload?.adminOnlyMessages === true;

      if (!name) {
        setGroupError("Group name is required.");
        return;
      }
      if (memberIds.length === 0) {
        setGroupError("Select at least one member.");
        return;
      }
      setGroupCreating(true);
      setGroupError("");
      try {
        await dispatch(
          createGroup({ name, memberIds, avatarUrl, description, adminOnlyMessages }),
        ).unwrap();
        closeGroupDialog();
        if (isMobile) setShowPanel(false);
      } catch (err) {
        setGroupError(
          typeof err === "string"
            ? err
            : err?.message || "Failed to create group. Try again.",
        );
      } finally {
        setGroupCreating(false);
      }
    },
    [dispatch, groupName, groupMemberIds, currentUser?.allowGroupChat, closeGroupDialog, isMobile],
  );

  const handleEditMessage = useCallback((messageId, newContent) => {
    const socket = getSocket();
    if (!socket?.connected) return;
    socket.emit("edit_message", { messageId, content: newContent });
  }, []);

  const handleBlockUser = useCallback(
    async (targetUserId) => {
      await dispatch(blockUser(targetUserId)).unwrap();
    },
    [dispatch],
  );

  const handleUnblockUser = useCallback(
    async (targetUserId) => {
      await dispatch(unblockUser(targetUserId)).unwrap();
    },
    [dispatch],
  );

  const handleDeleteMessage = useCallback(async (messageId, scope) => {
    const deleteScope = scope === "me" ? "me" : "everyone";

    // Prefer the socket for realtime sync across all participants.
    const socket = getSocket();
    if (socket?.connected) {
      socket.emit("delete_message", { messageId, scope: deleteScope });
      return;
    }

    // REST fallback when the socket is disconnected — still persists the
    // deletion and broadcasts to any connected clients via the server-side
    // socket.io instance.
    try {
      const res = await fetch(
        `${API_BASE}/messages/${messageId}?scope=${deleteScope}`,
        { method: "DELETE", headers: { Authorization: `Bearer ${authToken}` } },
      );
      const data = await res.json();
      if (!res.ok) return;
      if (data.scope === "me") {
        dispatch(messageDeletedForMe({ messageId, roomId: data.roomId }));
      } else {
        dispatch(messageDeleted({ messageId, roomId: data.roomId }));
      }
    } catch (err) {
      console.error("Failed to delete message:", err);
    }
  }, [dispatch, authToken]);

  return {
    input,
    search,
    showPanel,
    isMobile,
    activeRoom,
    activeContact,
    activeRoomId,
    headerStatus,
    messages,
    contacts,
    rooms,
    filteredContacts,
    messagesEndRef,
    messagesContainerRef,
    currentUser,
    chatUserId,
    unreadCounts,
    hasMoreOlder: !!activePagination?.hasMore,
    loadingOlder: !!activePagination?.loadingOlder,
    groupDialogOpen,
    groupName,
    groupMemberIds,
    groupCreating,
    groupError,
    sendError,
    sendingFirstMessage,
    uploadingFile,
    uploadProgress,
    setInput,
    setSearch,
    setShowPanel,
    setGroupName,
    handleSend,
    handleKeyDown,
    handleRetryMessage,
    handleMessagesScroll,
    handleSelectContact,
    handleSelectRoom,
    handleAcceptRequest,
    handleUploadFiles,
    getLastMessage,
    getUnreadCount,
    openGroupDialog,
    closeGroupDialog,
    toggleGroupMember,
    handleCreateGroup,
    handleEditMessage,
    handleDeleteMessage,
    handleBlockUser,
    handleUnblockUser,
    socketConnected,
  };
}
