export function createGameSession({ joinRoom, onChat, onRoom }) {
  let room;
  let stopChat;
  let starting;
  let sessionVersion = 0;

  return {
    async start(authenticated, existingRoom) {
      if (!authenticated || room) return room;
      if (starting) return starting;
      const version = sessionVersion;
      starting = (async () => {
        const joinedRoom = existingRoom ?? await joinRoom();
        if (version !== sessionVersion) {
          if (!existingRoom) joinedRoom.leave();
          return undefined;
        }
        room = joinedRoom;
        stopChat = joinedRoom.onMessage('chat', onChat);
        onRoom(joinedRoom);
        return joinedRoom;
      })();
      try { return await starting; }
      finally { if (version === sessionVersion) starting = undefined; }
    },
    sendChat(message) {
      if (room && message.length > 0 && message.length <= 200) room.send('chat', { message });
    },
    sendInput(input) {
      if (room && room.connection?.isOpen !== false) room.send('maze:input', input);
    },
    disconnect({ leave = true } = {}) {
      sessionVersion++;
      starting = undefined;
      const active = room;
      room = undefined;
      stopChat?.();
      stopChat = undefined;
      if (leave) active?.leave();
    },
    get connected() { return Boolean(room); },
  };
}
