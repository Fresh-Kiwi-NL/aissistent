# Live talking

An app opens one WebSocket to its own server, `/api/v1/live`. The server connects to the voice service, so keys stay on the server and every app works with every service. The voice model talks; work goes to a normal run in the same conversation.

```
app  <->  server  <->  voice service (GPT-Live, or OpenAI's Realtime protocol)
             |
             +-->  run with the chosen model, tools and approvals
```

Whether it is available, and with which voices, is in `live` of `GET /settings`. Change the voice with `PATCH /settings` and `liveVoice`.

## Messages

Sound is binary: 16-bit little-endian mono at 24 kHz, in both directions, without a header. The rest is JSON.

| From the app | Meaning |
|---|---|
| `{type:"start", token, conversationId?, model?}` | First message, within 10 seconds. `model` is for a new conversation. |
| sound | The microphone, all the time after `ready`, in pieces of about 40 ms. Send silence while muted. |
| `{type:"interrupted", id, ms}` | After `interrupt`, if something was playing: which answer, and how much of it was heard. |

| From the server | Meaning |
|---|---|
| `{type:"ready"}` | Start sending the microphone. |
| `{type:"conversation", id}` | A new conversation was made. This happens when something is first said. |
| `{type:"answer", id?}`, then sound | The sound that follows belongs to this answer. Play it in order. |
| `{type:"interrupt"}` | Stop playing now and drop what is left. |
| `{type:"caption", id, role, text}` | The whole text of a turn so far. |
| `{type:"working", working}` | A run started or stopped. |
| `{type:"end", reason, error}` | It is over, and why. |

Close the socket to stop. Approvals come through `GET /approvals` and the event stream, as always. They can only be given on the screen, because a voice in the room is no proof of who is speaking.

The app has to cancel echo, or the assistant interrupts itself.

On Android, open the microphone before the sound. An open microphone turns the phone to call sound: what is opened before that stays media sound, which can be silent, and the volume keys then change only the call. In Chrome on Android each entry in the list of microphones ("Speakerphone", "Headset earpiece") also decides where the sound comes out; the web client offers them under "Sound from".
