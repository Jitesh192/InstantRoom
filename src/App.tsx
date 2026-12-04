import { useEffect, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
  Plus,
  Sun,
  Moon,
  ArrowUpRight,
  Copy,
  Check,
  Loader2,
  X,
  Send,

  Users,
  MessageCircle,
  ArrowLeft,
} from "lucide-react";

import { supabase } from "./utils/supabase";
import "./App.css";
import "./chat-styles.css";

type RoomResult = {
  room_id: string;
  room_code: string;
  room_name: string;
};

type ChatMessage = {
  id: string;
  room_id: string;
  user_id: string;
  content: string;
  message_type: string;
  created_at: string;
};

type Participant = {
  id: string;
  room_id: string;
  user_id: string;
  display_name: string;
  joined_at: string;
};

const MESSAGE_PAGE_SIZE = 50;

function mergeMessagesChronologically(...groups: ChatMessage[][]): ChatMessage[] {
  const messagesById = new Map<string, ChatMessage>();

  for (const group of groups) {
    for (const message of group) {
      messagesById.set(message.id, message);
    }
  }

  return Array.from(messagesById.values()).sort((a, b) => {
    const timeDifference =
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
    return timeDifference || a.id.localeCompare(b.id);
  });
}

function App() {
  const [dark, setDark] = useState(true);
  const [roomCode, setRoomCode] = useState("");
  const [roomName, setRoomName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [modalMode, setModalMode] = useState<"create" | "join" | null>(null);
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);
  const [activeRoom, setActiveRoom] = useState<RoomResult | null>(null);
  const [currentUserId, setCurrentUserId] = useState("");
  const [copied, setCopied] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [onlineUsers, setOnlineUsers] = useState<string[]>([]);
  const [typingUsers, setTypingUsers] = useState<string[]>([]);
  const [messageDraft, setMessageDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [chatNotice, setChatNotice] = useState("");
  const messageListRef = useRef<HTMLDivElement | null>(null);
  const oldestMessageRef = useRef<ChatMessage | null>(null);
  const loadingOlderMessagesRef = useRef(false);
  const scrollBeforePrependRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);
  const shouldAutoScrollRef = useRef(true);
  
const channelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);

const localTypingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

const remoteTypingTimeoutsRef = useRef(
  new Map<string, ReturnType<typeof setTimeout>>()
);


  async function ensureAnonymousSession(): Promise<string> {
    const { data: sessionData, error: sessionError } =
      await supabase.auth.getSession();

    if (sessionError) throw sessionError;
    if (sessionData.session?.user) return sessionData.session.user.id;

    const { data, error } = await supabase.auth.signInAnonymously();
    if (error) throw error;
    if (!data.user) throw new Error("Could not create anonymous session.");
    return data.user.id;
  }

  async function handleSubmit() {
    if (!displayName.trim()) {
      setNotice("Please enter your display name.");
      return;
    }
    if (modalMode === "create" && !roomName.trim()) {
      setNotice("Please enter a room name.");
      return;
    }
    if (modalMode === "join" && !roomCode.trim()) {
      setNotice("Please enter a room code.");
      return;
    }

    try {
      setLoading(true);
      setNotice("");
      const userId = await ensureAnonymousSession();

      let data: RoomResult | null = null;
      let error: { message: string } | null = null;

      if (modalMode === "create") {
        const response = await supabase.rpc("create_room", {
          p_room_name: roomName.trim(),
          p_display_name: displayName.trim(),
        });
        data = response.data as RoomResult | null;
        error = response.error;
      } else {
        const response = await supabase.rpc("join_room", {
          p_room_code: roomCode.trim().toUpperCase(),
          p_display_name: displayName.trim(),
        });
        data = response.data as RoomResult | null;
        error = response.error;
      }

      if (error) throw new Error(error.message);
      if (!data?.room_id || !data.room_code) {
        throw new Error("Invalid response received from server.");
      }

      setCurrentUserId(userId);
      setActiveRoom(data);
      setModalMode(null);
      setRoomName("");
      setRoomCode("");
      setNotice("");
      setChatNotice("");
    } catch (err) {
      console.error("Room operation failed:", err);
      setNotice(
        err instanceof Error ? err.message : "Something went wrong. Please try again."
      );
    } finally {
      setLoading(false);
    }
  }

  async function copyRoomCode() {
    if (!activeRoom) return;
    try {
      await navigator.clipboard.writeText(activeRoom.room_code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setNotice("Unable to copy. Please copy the code manually.");
    }
  }

  useEffect(() => {
    if (!activeRoom || !currentUserId) return;

    let cancelled = false;

    async function loadRoomData() {
      setChatNotice("");
      setMessages([]);
      setHasMoreMessages(false);
      setLoadingOlderMessages(false);
      oldestMessageRef.current = null;
      loadingOlderMessagesRef.current = false;
      scrollBeforePrependRef.current = null;
      shouldAutoScrollRef.current = true;

      const [messageResult, participantResult] = await Promise.all([
        supabase
          .from("messages")
          .select("id, room_id, user_id, content, message_type, created_at")
          .eq("room_id", activeRoom!.room_id)
          // Fetch the newest page first. Reverse it for chronological display.
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(MESSAGE_PAGE_SIZE),
        supabase
          .from("participants")
          .select("id, room_id, user_id, display_name, joined_at")
          .eq("room_id", activeRoom!.room_id)
          .order("joined_at", { ascending: true }),
      ]);

      if (cancelled) return;

      if (messageResult.error) {
        console.error("Could not load messages:", messageResult.error);
        setChatNotice(`Messages could not be loaded: ${messageResult.error.message}`);
      } else {
        const newestFirst = (messageResult.data ?? []) as ChatMessage[];
        const newestPage = [...newestFirst].reverse();

        oldestMessageRef.current = newestPage[0] ?? null;
        setHasMoreMessages(newestFirst.length === MESSAGE_PAGE_SIZE);

        // Merge rather than replace so a real-time message received during the
        // initial fetch is not accidentally discarded.
        setMessages((current) =>
          mergeMessagesChronologically(
            newestPage,
            current.filter((message) => message.room_id === activeRoom!.room_id)
          )
        );
      }

      if (participantResult.error) {
        console.error("Could not load participants:", participantResult.error);
        setChatNotice((previous) =>
          previous || `People list could not be loaded: ${participantResult.error.message}`
        );
      } else {
        setParticipants((participantResult.data ?? []) as Participant[]);
      }
    }

    void loadRoomData();

    const channel = supabase
      .channel(`instantroom-${activeRoom.room_id}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "messages",
          filter: `room_id=eq.${activeRoom.room_id}`,
        },
        (payload) => {
          const incoming = payload.new as ChatMessage;
          setMessages((current) =>
            mergeMessagesChronologically(current, [incoming])
          );
        }
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "participants",
          filter: `room_id=eq.${activeRoom.room_id}`,
        },
        async () => {
          const { data, error } = await supabase
            .from("participants")
            .select("id, room_id, user_id, display_name, joined_at")
            .eq("room_id", activeRoom.room_id)
            .order("joined_at", { ascending: true });

          if (!error && data) setParticipants(data as Participant[]);
        }
      )
            .on("presence", { event: "sync" }, () => {
        const state = channel.presenceState<{ user_id: string }>();

        const onlineIds = Object.values(state)
          .flat()
          .map((presence) => presence.user_id);

        setOnlineUsers([...new Set(onlineIds)]);
      })
      
.on("broadcast", { event: "typing" }, ({ payload }) => {
  const { user_id, isTyping } = payload as {
    user_id: string;
    isTyping: boolean;
  };

  if (user_id === currentUserId) return;

  const existingTimer = remoteTypingTimeoutsRef.current.get(user_id);

  if (existingTimer) {
    clearTimeout(existingTimer);
  }

  if (isTyping) {
    setTypingUsers((current) =>
      current.includes(user_id) ? current : [...current, user_id]
    );

    const timer = setTimeout(() => {
      setTypingUsers((current) =>
        current.filter((id) => id !== user_id)
      );
      remoteTypingTimeoutsRef.current.delete(user_id);
    }, 2500);

    remoteTypingTimeoutsRef.current.set(user_id, timer);
  } else {
    setTypingUsers((current) =>
      current.filter((id) => id !== user_id)
    );

    remoteTypingTimeoutsRef.current.delete(user_id);
  }
})

  
      .subscribe(async (status) => {
  if (status === "SUBSCRIBED") {
    const result = await channel.track({
  user_id: currentUserId,
});

if (result !== "ok") {
  console.error("Presence tracking failed:", result);
}
  }

  if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
    setChatNotice("Live updates could not connect. Check your Supabase Realtime settings.");
  }
});
channelRef.current = channel;
    return () => {
      cancelled = true;
      void supabase.removeChannel(channel);
    };
  }, [activeRoom, currentUserId]);

  useEffect(() => {
    const element = messageListRef.current;
    if (!element) return;

    const previousPosition = scrollBeforePrependRef.current;
    if (previousPosition) {
      // Keep the same message under the user's eyes after older rows are prepended.
      element.scrollTop =
        previousPosition.scrollTop + (element.scrollHeight - previousPosition.scrollHeight);
      scrollBeforePrependRef.current = null;
      return;
    }

    // Follow new messages only when the reader was already near the bottom.
    if (shouldAutoScrollRef.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [messages]);

  async function loadOlderMessages() {
    const roomId = activeRoom?.room_id;
    const oldestMessage = oldestMessageRef.current;
    const element = messageListRef.current;

    if (
      !roomId ||
      !oldestMessage ||
      !element ||
      !hasMoreMessages ||
      loadingOlderMessagesRef.current
    ) {
      return;
    }

    loadingOlderMessagesRef.current = true;
    setLoadingOlderMessages(true);

    try {
      const { data, error } = await supabase
        .from("messages")
        .select("id, room_id, user_id, content, message_type, created_at")
        .eq("room_id", roomId)
        // Stable cursor handles messages that share the same created_at timestamp.
        .or(
          `created_at.lt.${oldestMessage.created_at},and(created_at.eq.${oldestMessage.created_at},id.lt.${oldestMessage.id})`
        )
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(MESSAGE_PAGE_SIZE);

      if (error) throw error;
      if (activeRoom?.room_id !== roomId) return;

      const olderNewestFirst = (data ?? []) as ChatMessage[];
      const olderPage = [...olderNewestFirst].reverse();
      setHasMoreMessages(olderNewestFirst.length === MESSAGE_PAGE_SIZE);

      if (olderPage.length > 0) {
        scrollBeforePrependRef.current = {
          scrollHeight: element.scrollHeight,
          scrollTop: element.scrollTop,
        };
        oldestMessageRef.current = olderPage[0];
        setMessages((current) =>
          mergeMessagesChronologically(
            olderPage,
            current.filter((message) => message.room_id === roomId)
          )
        );
      }
    } catch (error) {
      console.error("Could not load older messages:", error);
      setChatNotice(
        error instanceof Error
          ? `Older messages could not be loaded: ${error.message}`
          : "Older messages could not be loaded. Please try again."
      );
    } finally {
      loadingOlderMessagesRef.current = false;
      setLoadingOlderMessages(false);
    }
  }

  function handleMessageListScroll() {
    const element = messageListRef.current;
    if (!element) return;

    const distanceFromBottom =
      element.scrollHeight - element.scrollTop - element.clientHeight;
    shouldAutoScrollRef.current = distanceFromBottom < 120;

    if (element.scrollTop <= 48) {
      void loadOlderMessages();
    }
  }

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const content = messageDraft.trim();
    if (!content || !activeRoom || !currentUserId || sending) return;

    // Clear the sent draft immediately while keeping the input enabled and focused.
    // This also allows the user to compose the next message while this one is sending.
    setMessageDraft("");
    setChatNotice("");

    if (localTypingTimeoutRef.current) {
      clearTimeout(localTypingTimeoutRef.current);
      localTypingTimeoutRef.current = null;
    }

    // Tell other room members that this user has stopped typing this message.
    void channelRef.current?.send({
      type: "broadcast",
      event: "typing",
      payload: {
        user_id: currentUserId,
        isTyping: false,
      },
    });

    try {
      setSending(true);
      const { error } = await supabase.from("messages").insert({
        room_id: activeRoom.room_id,
        user_id: currentUserId,
        content,
      });
      if (error) throw error;
    } catch (err) {
      console.error("Message send failed:", err);
      setChatNotice(
        err instanceof Error ? err.message : "Your message could not be sent."
      );
      // Restore the failed message only if the user has not started another draft.
      setMessageDraft((currentDraft) => currentDraft.trim() ? currentDraft : content);
    } finally {
      setSending(false);
    }
  }

  function leaveRoom() {
    setActiveRoom(null);
    setMessages([]);
    setHasMoreMessages(false);
    setLoadingOlderMessages(false);
    oldestMessageRef.current = null;
    loadingOlderMessagesRef.current = false;
    scrollBeforePrependRef.current = null;
    shouldAutoScrollRef.current = true;
    setParticipants([]);
    setMessageDraft("");
    setChatNotice("");
    setNotice("");
    setDisplayName("");
    setCurrentUserId("");
  }

  function formatTime(value: string) {
    return new Date(value).toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
    });
  }

  const participantNames = new Map(
    participants.map((participant) => [participant.user_id, participant.display_name])
  );

  function updatePointerGlow(event: ReactPointerEvent<HTMLElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty("--pointer-x", `${event.clientX - bounds.left}px`);
    event.currentTarget.style.setProperty("--pointer-y", `${event.clientY - bounds.top}px`);
  }

  return (
    <main
      className={dark ? "app dark" : "app light"}
      onPointerMove={(event) => {
        if (event.pointerType !== "touch") updatePointerGlow(event);
      }}
      onPointerDown={updatePointerGlow}
    >
      <nav className="navbar">
        <a
          href="#"
          className="brand"
          onClick={(event) => event.preventDefault()}
        >
          <span className="brand-icon">i</span>
          <span>instantroom</span>
        </a>

        <div className="nav-right">
          <span className="privacy-label">
            <span className="status-dot"></span>
            No accounts required
          </span>
          <button
            className="theme-button"
            onClick={() => setDark(!dark)}
            aria-label="Toggle theme"
          >
            {dark ? <Sun size={19} /> : <Moon size={19} />}
          </button>
        </div>
      </nav>

      {activeRoom ? (
        <section className="instant-chat-page">
          <div className="instant-chat-heading">
            <div>
              <div className="announcement">
                <span className="announcement-dot"></span>
                YOUR PRIVATE ROOM
              </div>
              <h1>{activeRoom.room_name}</h1>
              <p>Share the room code with people you want to invite.</p>
            </div>
            <button className="chat-leave-button" onClick={leaveRoom}>
              <ArrowLeft size={17} />
              Leave room
            </button>
          </div>

          <div className="instant-chat-layout">
            <section className="instant-chat-panel">
              <header className="instant-chat-panel-header">
                <div className="instant-chat-panel-title">
                  <span className="live-dot"></span>
                  <div>
                    <strong>{activeRoom.room_name}</strong>
                    <small>Room code: {activeRoom.room_code}</small>
                  </div>
                </div>
                <button
                  className="chat-copy-code"
                  onClick={copyRoomCode}
                  title="Copy room code"
                >
                  {copied ? <Check size={17} /> : <Copy size={17} />}
                  {copied ? "Copied" : "Copy code"}
                </button>
              </header>

              <div
                className="instant-message-list"
                ref={messageListRef}
                onScroll={handleMessageListScroll}
              >
                {loadingOlderMessages ? (
                  <div
                    className="instant-chat-footnote"
                    role="status"
                    style={{ margin: "0 0 12px", padding: 0 }}
                  >
                    Loading older messages...
                  </div>
                ) : hasMoreMessages && messages.length > 0 ? (
                  <div
                    className="instant-chat-footnote"
                    style={{ margin: "0 0 12px", padding: 0 }}
                  >
                    Scroll to the top to load earlier messages
                  </div>
                ) : null}

                {messages.length === 0 ? (
                  <div className="chat-empty-state">
                    <span className="chat-empty-icon">
                      <MessageCircle size={25} />
                    </span>
                    <strong>No messages yet</strong>
                    <p>Send the first message to get the conversation started.</p>
                  </div>
                ) : (
                  messages.map((message) => {
                    const isOwn = message.user_id === currentUserId;
                    const sender = participantNames.get(message.user_id) || "Room member";
                    return (
                      <article
                        className={`instant-message ${isOwn ? "own" : ""}`}
                        key={message.id}
                      >
                        {!isOwn && (
                          <span className="instant-message-avatar">
                            {sender.slice(0, 1).toUpperCase()}
                          </span>
                        )}
                        <div className="instant-message-content">
                          <div className="instant-message-meta">
                            <strong>{isOwn ? "You" : sender}</strong>
                            <time>{formatTime(message.created_at)}</time>
                          </div>
                          <div className="instant-message-bubble">{message.content}</div>
                        </div>
                      </article>
                    );
                  })
                )}
              </div>

              {chatNotice && <div className="instant-chat-notice">{chatNotice}</div>}
              {typingUsers.length > 0 && (
  <div className="typing-indicator">
    {typingUsers
      .map((userId) => participantNames.get(userId) || "Someone")
      .join(", ")}{" "}
    {typingUsers.length === 1 ? "is" : "are"} typing...
  </div>
)}

              <form className="instant-chat-composer" onSubmit={sendMessage}>
                <input
                  value={messageDraft}
                  onChange={(event) => {
  const value = event.target.value;
  setMessageDraft(value);

  if (localTypingTimeoutRef.current) {
    clearTimeout(localTypingTimeoutRef.current);
  }

  if (!channelRef.current || !currentUserId) return;

  const broadcastTyping = (isTyping: boolean) => {
    void channelRef.current?.send({
      type: "broadcast",
      event: "typing",
      payload: {
        user_id: currentUserId,
        isTyping,
      },
    });
  };

  if (value.trim().length > 0) {
    broadcastTyping(true);

    localTypingTimeoutRef.current = setTimeout(() => {
      broadcastTyping(false);
      localTypingTimeoutRef.current = null;
    }, 1500);
  } else {
    broadcastTyping(false);
  }
}}
onBlur={() => {
  if (localTypingTimeoutRef.current) {
    clearTimeout(localTypingTimeoutRef.current);
    localTypingTimeoutRef.current = null;
  }

  void channelRef.current?.send({
    type: "broadcast",
    event: "typing",
    payload: {
      user_id: currentUserId,
      isTyping: false,
    },
  });
}}

                  placeholder="Write a message..."
                  maxLength={4000}
                  aria-label="Write a message"
                />
                <button
                  type="submit"
                  disabled={!messageDraft.trim() || sending}
                  aria-label="Send message"
                  title="Send message"
                  onPointerDown={(event) => event.preventDefault()}
                >
                  {sending ? <Loader2 size={18} className="spin" /> : <Send size={18} />}
                </button>
              </form>
              <p className="instant-chat-footnote">Messages are shared with everyone in this room.</p>
            </section>

            <aside className="instant-chat-sidebar">
              <div className="instant-sidebar-card">
                <div className="instant-sidebar-title">
                  <Users size={18} />
                  <strong>People in this room</strong>
                  <span>{participants.length}</span>
                </div>
                <div className="instant-participant-list">
                  {participants.map((participant) => (
                    <div className="instant-participant" key={participant.id}>
                      <span className="instant-participant-avatar">
                        {participant.display_name.slice(0, 1).toUpperCase()}
                      </span>
                      <span>{participant.display_name}</span>
                      {onlineUsers.includes(participant.user_id) && (
  <small className="online-status">Online</small>
)}
                      {participant.user_id === currentUserId && <small>You</small>}
                    </div>
                  ))}
                  {participants.length === 0 && (
                    <p className="instant-muted">Loading room members...</p>
                  )}
                </div>
              </div>

              <div className="instant-sidebar-card instant-share-card">
                <span className="instant-share-icon"><Copy size={19} /></span>
                <strong>Invite someone</strong>
                <p>Share this code so they can join your conversation.</p>
                <div className="instant-share-code">{activeRoom.room_code}</div>
                <button onClick={copyRoomCode}>
                  {copied ? <Check size={16} /> : <Copy size={16} />}
                  {copied ? "Copied" : "Copy room code"}
                </button>
              </div>
            </aside>
          </div>
        </section>
      ) : (
        <>
          <section className="hero">
            <div className="hero-content">
              <div className="announcement">
                <span className="announcement-dot"></span>
                Simple conversations. No accounts.
              </div>

              <h1>
                Conversations,
                <br />
                without the <span>complications.</span>
              </h1>

              <p className="hero-description">
                Create a room, share a link, and start talking. No signup, no
                email verification, no unnecessary steps.
              </p>

              <div className="action-card">
                <button
                  className="create-button"
                  disabled={loading}
                  onClick={() => {
                    setNotice("");
                    setModalMode("create");
                  }}
                >
                  <Plus size={18} />
                  Create a room
                  <span className="button-arrow"><ArrowUpRight size={18} /></span>
                </button>

                <div className="join-divider">
                  <span></span>
                  <p>OR JOIN AN EXISTING ROOM</p>
                  <span></span>
                </div>

                <div className="join-form">
                  <input
                    type="text"
                    placeholder="Enter room code..."
                    value={roomCode}
                    onChange={(event) => setRoomCode(event.target.value.toUpperCase())}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        setNotice("");
                        setModalMode("join");
                      }
                    }}
                    maxLength={32}
                  />
                  <button
                    disabled={loading}
                    onClick={() => {
                      setNotice("");
                      setModalMode("join");
                    }}
                  >
                    Join room →
                  </button>
                </div>

                {notice && <p className="notice">{notice}</p>}
              </div>

              <div className="hero-footnote">
                <span>✳</span>
                Your conversations, your space.
                <span className="foot-separator">·</span>
                Free to get started.
              </div>
            </div>

            <div className="preview-area">
              <div className="preview-glow"></div>
              <div className="chat-preview">
                <div className="preview-header">
                  <div>
                    <div className="preview-room-label">CURRENT ROOM</div>
                    <h3>Weekend plans</h3>
                  </div>
                  <span className="live-badge">
                    <span className="status-dot"></span>
                    Live
                  </span>
                </div>
                <div className="preview-members">
                  <div className="avatars">
                    <span className="avatar avatar-one">A</span>
                    <span className="avatar avatar-two">J</span>
                    <span className="avatar avatar-three">M</span>
                  </div>
                  <span>3 people here</span>
                </div>
                <div className="preview-messages">
                  <div className="message-row">
                    <span className="message-avatar avatar-one">A</span>
                    <div>
                      <div className="message-meta">Alex <span>10:41 AM</span></div>
                      <div className="message-bubble">Hey everyone! 👋</div>
                    </div>
                  </div>
                  <div className="message-row">
                    <span className="message-avatar avatar-two">J</span>
                    <div>
                      <div className="message-meta">Jordan <span>10:42 AM</span></div>
                      <div className="message-bubble">Ready for the weekend?</div>
                    </div>
                  </div>
                  <div className="message-row own-message">
                    <div>
                      <div className="message-meta own-meta">You <span>10:43 AM</span></div>
                      <div className="message-bubble own-bubble">Absolutely! Let's do it.</div>
                    </div>
                  </div>
                </div>
                <div className="preview-typing">
                  <span className="typing-dots">•••</span>
                  Someone is typing
                </div>
                <div className="preview-input">
                  <span>Message the room...</span>
                  <span className="send-icon">↑</span>
                </div>
              </div>
              <div className="floating-note note-top"><span>✦</span> No signup needed</div>
              <div className="floating-note note-bottom">
                <span className="status-dot"></span>
                Real-time conversations
              </div>
            </div>
          </section>

          <section className="features">
            <div className="feature">
              <span className="feature-icon">↗</span>
              <div><h3>Anonymous by default</h3><p>No account, signup or email verification.</p></div>
            </div>
            <div className="feature">
              <span className="feature-icon">⌁</span>
              <div><h3>Room-based conversations</h3><p>Share a code and talk with your people.</p></div>
            </div>
            <div className="feature">
              <span className="feature-icon">◉</span>
              <div><h3>Works across devices</h3><p>Comfortable on phones, tablets and PCs.</p></div>
            </div>
          </section>

          <section className="community-feedback" aria-labelledby="community-feedback-title">
            <div className="community-feedback-copy">
              <span className="section-eyebrow">COMMUNITY INPUT</span>
              <h2 id="community-feedback-title">Good conversations start with good feedback.</h2>
              <p>
                We want to keep improving InstantRoom with perspectives from
                software engineers, legal professionals, students and everyday
                users. Different experiences help us make the product clearer,
                more useful and easier to use.
              </p>
            </div>
            <div className="feedback-audiences" aria-label="Perspectives we welcome">
              <span>Software engineers</span>
              <span>Legal professionals</span>
              <span>Students</span>
              <span>Creators</span>
              <span>Teams and communities</span>
              <span>Everyday users</span>
            </div>
          </section>

          <footer className="footer">
            <span>© 2026 InstantRoom</span>
            <span>Made for conversations that matter.</span>
          </footer>
        </>
      )}

      {modalMode && (
        <div
          className="modal-overlay"
          onClick={() => {
            if (!loading) setModalMode(null);
          }}
        >
          <div className="create-modal" onClick={(event) => event.stopPropagation()}>
            <button
              className="modal-close"
              disabled={loading}
              onClick={() => setModalMode(null)}
            >
              <X size={19} />
            </button>
            <span className="modal-icon">＋</span>
            <h2>{modalMode === "create" ? "Create a room" : "Join a room"}</h2>
            <p>
              {modalMode === "create"
                ? "Give your conversation a name to get started."
                : "Enter your name to join this conversation."}
            </p>

            {modalMode === "create" && (
              <>
                <label htmlFor="room-name">Room name</label>
                <input
                  id="room-name"
                  type="text"
                  placeholder="e.g. Weekend plans"
                  value={roomName}
                  onChange={(event) => setRoomName(event.target.value)}
                  maxLength={50}
                  disabled={loading}
                />
              </>
            )}

            {modalMode === "join" && (
              <>
                <label htmlFor="join-code">Room code</label>
                <input
                  id="join-code"
                  type="text"
                  placeholder="Enter room code"
                  value={roomCode}
                  onChange={(event) => setRoomCode(event.target.value.toUpperCase())}
                  maxLength={32}
                  disabled={loading}
                />
              </>
            )}

            <label htmlFor="display-name">Your display name</label>
            <input
              id="display-name"
              type="text"
              placeholder="e.g. Jitesh"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              maxLength={30}
              disabled={loading}
            />

            {notice && <p className="notice">{notice}</p>}

            <button
              className="create-button modal-submit"
              onClick={handleSubmit}
              disabled={loading}
            >
              {loading ? (
                <>
                  <Loader2 size={18} className="spin" />
                  Please wait...
                </>
              ) : (
                <>{modalMode === "create" ? "Create room →" : "Join room →"}</>
              )}
            </button>
          </div>
        </div>
      )}
    </main>
  );
}

export default App;
