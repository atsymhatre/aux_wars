# Aux Wars

Real-time rooms for six people. Everyone drops a YouTube clip (15 seconds), the room rates each one from 1 to 10, and after three rounds the highest average wins. There's also a live soundboard and chat.

## Run it

Requires Node.js 18 or newer.

```powershell
npm install
npm start
```

Open http://localhost:3000 in two or more browser windows to test. The port can be changed with the `PORT` environment variable.

## How a battle works

- **Rooms:** create a room with a blank room code, or join with a 4-character code. Rooms hold up to 6 people. A 7th person is turned away.
- **Theme:** each room gets a random genre. Everyone can vote to skip it. Two-thirds of the active people (4 of 6) re-roll the theme.
- **Rounds:** 3 rounds. In each round every member uploads one YouTube link and a start time. Only 15 seconds play per clip.
- **Ratings:** everyone except the uploader rates each clip 1 to 10. Rating ends early once everyone has voted, or after 12 seconds.
- **Blocked videos:** the clip plays through YouTube's embedded player. If it can't be embedded, the clip is skipped and the uploader is asked for another link.
- **Winner:** the member with the highest average rating across all three rounds.
- **Soundboard:** everyone hears each sound at the same time. Each person has a 2-second cooldown.

## Files

| File | What it does |
| --- | --- |
| `server.js` | HTTP static server and WebSocket game server: rooms, phases, voting, chat, sounds |
| `public/index.html` | Layout |
| `public/styles.css` | Black, green and red theme and parallax styling |
| `public/app.js` | Client logic, YouTube player, parallax triangles |
| `public/sounds.js` | Soundboard (synthesized fart, quack and laugh placeholders) |

## Before you go live

- **Genre list:** the placeholder list is in `THEMES` at the top of `server.js`. Replace it with your real list.
- **Your own sounds:** put audio files in `public/sounds/`, then add an entry to the `sounds` object in `public/sounds.js` and its key to `SOUND_KEYS` in `server.js`. The commented example in `sounds.js` shows the format.
- **Rooms and players are kept in memory.** Restarting the server clears every room. There are no accounts, and display names are not checked for uniqueness.
- **Blocked videos are found at play time,** not when the link is submitted. If that turns out to be annoying, a YouTube Data API key can check embeddability up front.
- **Hosting:** it needs a host that supports long-running Node servers with WebSockets (Render, Railway, Fly.io, or a VPS). Serverless hosts such as Vercel won't work for the live features.
- **Copyright:** the app plays YouTube videos through the official embedded player and does not download any audio. Only link to content you're allowed to share.
