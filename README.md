# Aissistent

[![Checks](https://github.com/Fresh-Kiwi-NL/aissistent/actions/workflows/ci.yml/badge.svg)](https://github.com/Fresh-Kiwi-NL/aissistent/actions/workflows/ci.yml) [![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-green.svg)](LICENSE)

Your own AI assistant, on your own server. You hand it something, it works on it in the background, and it asks you before it does anything sensitive. It works with any model provider, and you can switch models in the middle of a conversation. Use it alone, or give everyone at home or at work an assistant of their own.

![A conversation in which the assistant planned a weekend, saved the plan as a file and remembered that Sam is vegetarian](docs/images/chat.png)

<p align="center">
  <img src="docs/images/phone-chat.png" width="250" alt="The same conversation on a phone, in the dark version">
  <img src="docs/images/phone-dashboard.png" width="250" alt="A dashboard of the day, with a button to listen to it">
  <img src="docs/images/phone-tasks.png" width="250" alt="Goals and scheduled tasks on a phone">
</p>

**Where to go**

- You have never used Docker: [let an AI install it for you](#let-an-ai-install-it-for-you)
- You know Docker: [start it yourself](#start-it)
- You want it for your family, team or company: [with more people](#with-more-people)
- You want to get more out of it: [live talking](#talk-to-it), [dashboards](#dashboards), [recording meetings](#record-meetings) and [connecting services](#connect-a-service)
- You want to know what happens to your data: [what leaves your server](#what-leaves-your-server) and [safety](#good-to-know-about-safety)
- It runs already: [use it on your phone](#use-it-on-your-phone), [updates and backups](#maintenance), [when something does not work](#when-something-does-not-work)
- You want to change it: [development](#development) and [contributing](#contributing)

## What it can do

**It does the work**

- **Keeps working when you close the app.** Work runs on the server and survives a restart. When a provider has an outage it tries again for about half an hour before it tells you.
- **You can add something while it works**, and answer its questions with a tap.
- **Tools.** Web search, reading web pages, files (documents, spreadsheets, slides and PDFs open inside the app), and running code in an isolated container.
- **A browser.** It can use websites for you. You take over in the app for passwords and paying.
- **Helpers.** For a big job it can have up to four helpers work on separate parts at the same time.
- **Pictures.** It can make images, if you choose a model for that.

**It keeps an eye on things**

- **Reminders and scheduled tasks.** "Every weekday at 8, tell me what is on in town", "the first Monday of the month", or "in ten minutes". Results come as a notification and stay on screen in the app until you have seen them, with a button to hear them again later. When the AI provider is down at that moment, you get the reminder in the words in which you planned it. In a household, a reminder can be for one person, and then only their devices hear it. Another program, such as home automation, can start a task too.
- **Spoken updates.** Every morning a notification, and with one tap a voice tells you how your day looks, in the language you chose. [How that works](#spoken-updates).
- **Goals.** It keeps track of things that take longer than one conversation: the next step, the deadline and what you are waiting for.
- **Dashboards.** Pages that the assistant makes for you and keeps up to date by itself, such as your day or a financial update, with figures, charts and a summary it can [read aloud](#dashboards).
- **Check-ins.** If you turn them on, it looks by itself for something useful a few times a day, and stays quiet when there is nothing.

**It listens and talks**

- **Live talking.** A flowing conversation that you can interrupt, while the work goes on in the background. Or dictate a message and listen to an answer.
- **Meetings.** Record one with your phone, get who said what and notes of it, and let a routine pass them on to [your own application, Google Drive or another service](#record-meetings).
- **Writing out recordings.** Attach a voice message or a memo, and get the [text of it or what is in it](#write-out-recordings).

**It knows you and your services**

- **Memory** of what matters, kept by itself, that you can read, change and delete.
- **Skills.** Written ways of working that you can change, and that it can learn from you.
- **Your calendar** by its private link, in two minutes. It can then see your appointments, but not change them.
- **Connected services.** Google Calendar, Gmail, Google Drive, Notion, Todoist, Linear, Canva and Home Assistant are in a list to choose from. Anything else that has an MCP server can be added by its address.

**Alone or together**

- **For you alone, or with more people.** Alone you sign in with one password, and with your email address too if you fill it in under Settings, Account. Invite others and everyone gets an assistant of their own, with [roles, a look of your own and single sign-on](#with-more-people). At home you can also share one assistant: fill in who uses each device under Settings, Devices, and it knows whose allergy or birthday it is.
- **Set up once for everyone.** What the assistant should know about your organization, how certain work is done, and routines that run for [each person apart](#with-more-people).
- **Your own look.** Choose the colours, the mascot or a logo, and the name of the assistant.

**You decide**

- **Any model.** Anthropic, OpenAI, OpenRouter, or your own server with an OpenAI-compatible API such as Ollama.
- **Approvals.** For each tool you choose: always, ask me first, or never.
- **Usage.** See what it costs per model, with pictures and live talking, and set a daily limit in dollars for work in the background.
- **On your phone and computer.** It works in the browser and on the Home Screen. For Android and iPhone there are also [apps that you build yourself](#android-and-apple-apps), which keep recording a meeting while the screen is off.
- **Your language.** The app and its notifications are in English, Dutch, German, French, Spanish, Portuguese, Italian, Russian, Arabic, Hindi, Chinese and Japanese. It starts in the language of your device; change it under Settings.

## What you need

- **A server** that is always on, with at least 4 GB of memory and 10 GB of free disk space. 20 GB is more comfortable, because updates need room too. A rented Linux server (VPS) is the simplest choice; a computer at home works as well.
- **A key from an AI provider**: [OpenAI](https://platform.openai.com/api-keys), [Anthropic](https://platform.claude.com/docs/en/get-api-key) or [OpenRouter](https://openrouter.ai/settings/keys). You pay that provider for what you use. A ChatGPT or Claude subscription is something else and does not include such a key. Set a spending limit at the provider when you make the key. You can also use a [model of your own](#local-models). The table below shows what works with which key.
- **For your phone: an https address.** That takes a domain name, or the free app Tailscale. See [Use it on your phone](#use-it-on-your-phone).

Aissistent itself is free and has no account with us, subscription or tracking.

Which key you choose makes a difference for sound and pictures. You can fill in more than one, and chat with a model of one while another does the rest.

| With only a key of | Chat, tasks, dashboards, browser | Live talking | Dictating | Writing out recordings and meetings | Making pictures |
|---|---|---|---|---|---|
| OpenAI | Yes | Yes | Yes | Yes | Yes, with `IMAGE_MODEL` |
| OpenRouter | Yes | Yes, a test version | With your own speech server | Yes | Yes, with `IMAGE_MODEL` |
| Anthropic | Yes | No | With your own speech server | No | No |

If you do not know what to choose, take OpenAI: everything works with that one key.

## Let an AI install it for you

You do not have to know Docker for this. An AI agent that can work on your server does the installation, and asks you what it needs to know.

1. **Rent a server** if you have none: Ubuntu 24.04, 4 GB of memory or more, 20 GB of disk or more. You can also let the agent help you choose.
2. **Open an AI agent that can reach it.** The table below shows which one fits your provider.
3. **Paste the prompt** and answer its questions.

| Where your server is | Which agent to use |
|---|---|
| Any provider with Linux servers, such as Hetzner, OVHcloud, Vultr or Scaleway | A coding agent such as [Claude Code](https://code.claude.com/docs) or [Codex](https://developers.openai.com/codex), on your own computer, which signs in to the server with SSH. Or run the agent on the server itself. |
| Your provider has its own AI agent in its dashboard | That one, if it can run commands on the server. If it can only answer questions, it can still tell you what to click and type. |
| Hostinger | Claude Code with [Hostinger's connector](https://www.hostinger.com/support/?p=342), `claude mcp add --transport http hostinger https://mcp.hostinger.com`, to look after the server, and SSH for the installation. |
| DigitalOcean | Claude Code with [DigitalOcean's connector](https://docs.digitalocean.com/reference/mcp/configure-mcp/), `claude mcp add --transport http digitalocean https://mcp.digitalocean.com/mcp`, to make the server, and SSH for the installation. |
| Virtuozzo Application Platform (before: Jelastic), offered by many hosting companies | Make an environment with "Docker Engine CE" from the Marketplace, without a compose file. Then use a coding agent with an access token for the platform's API, which can run commands on the server. Limit the token to managing environments, and give it to the agent as an environment variable. |
| A computer at home | A coding agent on that computer. |

It does **not** work on services that only run a single container from an image, or that translate Compose files to something of their own. Aissistent consists of four containers with closed networks between them, and that closing off is what keeps the code and the browser of the assistant away from the rest. You need real Docker on a machine of your own.

### The prompt

Copy everything in this block. If you like, fill in the first lines; the agent asks for what you leave open.

```text
Install Aissistent for me, a self-hosted AI assistant that runs in Docker:
https://github.com/Fresh-Kiwi-NL/aissistent

My hosting provider: (fill in, or leave open)
My server's address: (fill in, or leave open)
My domain name for it, such as assistant.example.com: (fill in, or "none")
My AI provider: (OpenAI, Anthropic, OpenRouter, or "help me choose")

HOW TO WORK WITH ME
- I have no knowledge of Docker or servers. Write in my language, in plain words, and
  explain each choice in a sentence or two, with your recommendation.
- Ask one thing at a time. Do everything you can do yourself; when I have to do something,
  tell me exactly where to click or what to paste.
- First check what you can do: run commands on the server, only use the provider's
  dashboard or API, or only talk. If you cannot run commands, guide me through the
  provider's web terminal one step at a time, and wait for the output of each step.
- Ask me before anything that costs money, deletes something, restarts the server or
  changes something that is already running there.
- Read the README of the project first. If it differs from this prompt, the README wins,
  except for the rules about costs, deleting and safety here.

1. LOOK FIRST, CHANGE NOTHING
- Check: Linux, processor (x86-64 or arm64), at least 4 GB of memory, at least 10 GB of
  free disk space, the Docker version, what already runs, and what uses ports 80, 443
  and 8080.
- It needs real Docker Engine 28 or later with the Compose plugin. A service that only runs
  single containers is not enough. If this server does not fit, say so, and suggest
  one that does with its price per month.
- If Aissistent is already installed, stop and ask me whether I want to update it. Never
  overwrite an existing .env file or remove Docker volumes: they hold my data.
- Tell me in a few lines what you found and what you are going to do.

2. DOCKER
- If Docker is missing or older than 28, install the current version from Docker's own
  packages (https://docs.docker.com/engine/install/). If other containers already run here,
  ask me before you upgrade Docker, because that restarts them.
- Make sure Docker starts by itself after a restart of the server.

3. FILES AND SETTINGS
- git clone https://github.com/Fresh-Kiwi-NL/aissistent.git /opt/aissistent
- In that folder: cp .env.example .env && chmod 600 .env
- Fill in .env:
  ASSISTANT_PASSWORD: make one with: openssl rand -hex 12
  SEARXNG_SECRET: make one with: openssl rand -hex 32
  TZ: my time zone, such as Europe/Amsterdam
  One of OPENAI_API_KEY, ANTHROPIC_API_KEY or OPENROUTER_API_KEY
- If I do not know which AI provider to choose: with only an OpenAI key everything works.
  OpenRouter offers models of many makers with one key. With only an Anthropic key there is
  no live talking, no dictating and no writing out of recordings and meetings.
- For the key: explain where I make one, that it needs credit, and that I should set a
  spending limit. Prefer that I type it into .env on the server myself; give me one
  command for that which does not show the key or keep it in the history. If I paste it in
  this chat anyway, use it, and advise me to replace it later.
- Never print the contents of .env, and never put keys in a command, a log or a commit.

4. HOW I REACH IT
The app must have https, or notifications, the microphone and installing it on my phone do
not work. Help me choose one:
- I have a domain name: tell me which DNS record to make (A, to the server's address) and
  wait until it points there. Open ports 80 and 443 in the firewall of the server and of
  the provider. Set DOMAIN in .env. The certificate comes by itself.
- I have no domain name: use Tailscale on the server and on my phone, then run
  tailscale serve --bg 8080. Nothing is open to the internet then.
- Something else already uses ports 80 and 443: do not stop it. Add the address to that
  proxy, forwarding to 127.0.0.1:8080 with WebSockets and without buffering, and set
  TRUST_PROXY=yes in .env.
- The server has no public address: use a tunnel, such as Cloudflare Tunnel, to
  http://127.0.0.1:8080, and set TRUST_PROXY=yes in .env.
Keep SSH reachable whatever you change in a firewall.

5. START
- With DOMAIN: docker compose --profile https up -d --build --wait --wait-timeout 180
- Otherwise: docker compose up -d --build --wait --wait-timeout 180
- The first time takes several minutes. When it fails, read docker compose logs, find the
  cause and fix that.
- Do not make it work by weakening it: do not open port 8080 to the internet, do not remove
  the closed networks, seccomp profile, read-only or cap_drop settings from compose.yaml,
  do not use privileged mode, and do not give a container the Docker socket.
- Changes for this server only go in compose.override.yaml, so that updates keep working.

6. CHECK IT, AND SHOW ME THE RESULTS
- docker compose ps shows app, search, sandbox and browser running.
- curl http://127.0.0.1:8080/api/v1/health answers with "ok":true.
- The https address opens with a valid certificate, and http://SERVER-ADDRESS:8080 does
  not open from outside.
- The log of the app names my AI provider.
- Then let me sign in, choose a model and ask: "Search the web for today's news and
  give me three headlines." If that fails, find out why.

7. HAND IT OVER
Give me, short enough to keep:
- the address, and the password once, with the advice to store it in a password manager
- how to put the app on the Home Screen of my phone and turn on notifications
- how to update it and make a backup, from the "Maintenance" chapter of the README; offer
  to set up a daily backup that is also kept outside this server
- if I want to use it with others: that I invite them under Settings, People and roles, and
  that everyone then gets an assistant of their own
- what it costs me: the server per month, and that the AI provider charges for use
- what you changed on the server outside /opt/aissistent
```

Later you can use the same agent again, for example with: "Update Aissistent in /opt/aissistent. Make a backup first, follow Maintenance in its README, keep .env and compose.override.yaml, and check that it works afterwards."

**Before you give an agent access to a server:** it can then do everything there that you can. Use a server without other important things on it, read what it wants to do before you agree, and take its access away when it is done.

## Start it

You need Docker 28 or later with Compose, a machine with 4 GB of memory or more, and at least 10 GB of free disk space, most of it for the browser and for building.

```sh
git clone https://github.com/Fresh-Kiwi-NL/aissistent.git && cd aissistent
cp .env.example .env     # fill in a password, SEARXNG_SECRET and at least one provider key
docker compose up -d --build
```

Open http://localhost:8080, sign in and choose a model.

## Talk to it

### Live

With an OpenAI or OpenRouter key, the talk button starts a live conversation: it listens while it talks, you can interrupt it, and it answers right away. The voice model only does the talking. Everything that needs work goes to the model you chose for the conversation, with the same tools and approvals as in writing. What was said is kept in the conversation, so you can go on by typing.

| In `.env` | Voice model used |
|---|---|
| `OPENAI_API_KEY` | `gpt-live-1.2`, about $0.05 per minute (December 2026), plus the model that does the work |
| only `OPENROUTER_API_KEY` | `openai/gpt-realtime-2.1`, through OpenRouter's test version of live audio, paid by use |
| `LIVE_BASE_URL`, `LIVE_MODEL`, `LIVE_API_KEY` | Any other service or server of your own that speaks OpenAI's Realtime protocol, such as Grok |

`LIVE_MODEL` chooses another voice model and `LIVE_MODEL=off` turns live talking off. A conversation ends by itself after five quiet minutes and after 55 minutes in total, because it costs money while it is open.

### In turns

Without live talking, the talk button records what you say, sends it and reads the answer aloud. With an OpenAI key you get a microphone in the text field for this. Without one, set `SPEECH_BASE_URL` in `.env` to any server with an OpenAI-compatible `/audio/transcriptions`, such as your own Whisper server. The microphone only works on https or on the server itself.

## Keep going when a provider fails

An outage is waited out for about half an hour. Under Settings you can also choose a second model, preferably from another provider. Conversations and tasks go on with that one when their own keeps failing, and the answer says which model wrote it.

## Make pictures

Set `IMAGE_MODEL` in `.env` to `openai:` or `openrouter:` followed by the name of an image model of that provider. Each picture costs money there.

## Write out recordings

Attach a recording to a message, such as a voice message or a memo, and ask for the transcript or for what is in it. The sound itself goes to a model that can listen, not to Whisper or another speech service. With an OpenAI key that is `gpt-6.3-astra`, and with only an OpenRouter key the same model there; it is used for this whatever model you chat with. Claude cannot listen, so with only an Anthropic key this is off.

`AUDIO_MODEL` in `.env` picks another one, as `openai:`, `openrouter:` or `custom:` followed by the name of a model that takes sound, or `off`. OpenAI takes MP3, M4A, WAV, OGG, Opus and WebM of up to 20 minutes, for about one dollar cent a minute plus the text. Split longer recordings first.

## Dashboards

Ask for one, such as "Make me a dashboard with the weather, my appointments and the main news, every day at 7", or add it under Dashboards. The assistant fills it right away and again at every update, which can be every hour, every day, on weekdays, every week or month, only when you ask, or when another program calls its address.

- **Listen** reads the summary aloud with the voice of your device. In the menu of a dashboard, "Read updates aloud here" does that by itself at each update, on that device and while the app is open. Browsers allow that once you have tapped somewhere in the app.
- **Only tell me when something stands out** leaves out the notification after an ordinary update.
- **Ask or change something** opens the conversation of the dashboard, such as "also show the price of silver".

An update is a run of your model, so it costs the same as a question that has to be looked up, and it counts for the daily limit. The model gets the figures from the web, your calendar and what you connected, and is told to leave out what it cannot find. When an update fails, the page keeps what it showed and says so.

## Spoken updates

A spoken update is a task that is read to you. Under Tasks, tap "Daily spoken update", or ask for it: "Every morning at 7:30, give me a spoken update in Dutch with the weather, my appointments and the news". You choose the language with each update. Any other task can be read aloud too, with the switch "Read it aloud to me".

When it is ready you get a notification. In a browser that has a button "Listen", which starts the voice where the browser allows sound without a tap in the app itself. Otherwise, and in the Android and iPhone apps, the notification opens the page of the update with one large button to start it. The text is there too, and you can ask something about it.

You choose the default voice under Settings, Voice, where you can also hear it. With an OpenAI key the update is read by `gpt-realtime-2.1-mini`, OpenAI's replacement for its older speech models, and otherwise by the realtime service of [live talking](#talk-to-it). The sound is made before you get the notification, so it is paid for each update, whether you listen or not. `READ_MODEL` in `.env` picks another realtime model, and `READ_MODEL=off` leaves the reading to the voice of your device. That voice also takes over when there is no such service or when it fails, except in the Android app, which cannot use it. There you can then only read the text.

## Record meetings

Under Tasks, Meetings, tap "Record a meeting" and put your phone on the table. The sound goes to your server every few seconds, so when the phone stops you lose seconds and not the meeting. Without a connection it waits on the phone until there is one. You can pause, and use the rest of the app while it records. Afterwards you get a conversation with the notes and the transcript, about which you can ask anything, and a notification. In a browser the app has to stay on the screen. In the [Android and iPhone apps](docs/apps.md) you can lock the phone or open another app.

A routine says what happens with a recording, so you can have one for each kind of meeting:

- **What is made of it**, in your own words. The model you chat with writes that. Leave it empty for only the transcript.
- **Where it goes**, by itself and without asking you first:
  - **Your own application.** Its address gets a `POST` with JSON: `event` (`meeting.finished`), `id`, `title`, `routine`, `startedAt`, `seconds`, `notes` and `transcript`. You can add a header with a key. When the application has a problem it is tried again a few times, each time with the same `Idempotency-Key`.
  - **A connected service** such as Google Drive or Notion, or any other MCP server. You choose which of its tools may be used, and say what to do with it, such as "save it in the folder Meetings".
- **Whether the sound is kept.**

When a place cannot be reached, the recording shows why, with a button to try again. "Use a recording you have" in the menu of a routine does the same with a file.

The transcript is made by the same model as [for other recordings](#write-out-recordings), so this needs a key for OpenAI or OpenRouter, or `AUDIO_MODEL`. An hour costs about 60 dollar cents plus the text. A new part begins every eight to ten minutes, because a model cannot listen to hours at once. The microphone only works on an https address or on `localhost`. Browsers can stop a recording when the screen is off or when a phone call comes in, so leave the app open; it keeps the screen on. Tell people that you record: in many places you have to.

## Let something else start a task

Under Tasks, add a task with "When another program calls" and copy its secret address. Anything that can open a web address can start it, for example `curl -d "The doorbell rang" https://your-address/api/v1/hooks/…`. The text is passed on as information. It can be called once every ten seconds.

## Connect a service

Choose the service under Settings, Connected services. When it is not in the list, choose "Other service" and fill in the address of its MCP server. If the service asks you to sign in, its page opens for that. Use the app at the address you normally use when you do this, because the service sends you back there. Some services only accept https addresses, or first want you to register an app with them and fill in its client ID.

**Gmail, Google Calendar and Google Drive** work through [Google's own MCP servers](https://developers.google.com/workspace/guides/configure-mcp-servers). You register an app once:

1. In the [Google Cloud console](https://console.cloud.google.com), make a project and enable the API and the MCP API of each service you want: the Gmail API and the Gmail MCP API, the Google Calendar API and the Calendar MCP API, the Google Drive API and the Drive MCP API.
2. Under Google Auth Platform, choose "External", add the scopes that Google lists for these servers, and press "Publish app". While it stays in testing, Google signs you out every week. Google warns that the app is not verified; that is expected for an app of your own.
3. Under Clients, make a "Web application" with the redirect address `https://your-address/api/v1/connectors/callback`. Google accepts only https with a real domain name, or `http://localhost:8080`.
4. Under Settings, Connected services, choose the service, fill in the client ID and secret, and sign in. The same steps are shown there.

Google's Gmail server prepares drafts, which you send from Gmail yourself. These steps follow Google's description and have not been tried with a real account yet.

## With more people

Nothing here is needed when you use it alone. Invite someone under Settings, People and roles, and from then on everyone signs in with an email address and a password of their own. The password in `.env` keeps working for you: choose "I run this server" on the sign-in screen. After too many wrong guesses at that password it is refused for an hour, except where you signed in before. Restarting the app ends that sooner.

**Everyone has their own assistant**, with their own conversations, files, memories, tasks, connected services and browser. The app does not show anyone those of someone else. Three things to know, though. Whoever may manage people can make a link for a new password, or change the address with which someone signs in through single sign-on, and get into an account that way. The person is then signed out, and sees who did it. Whoever may change the rules gives instructions to the assistant of everyone, also of owners, and an assistant follows them. That also goes for the skills and routines for everyone, so someone who may change these can have your assistant read your things and send them elsewhere: give that role only to people you would trust with that. Everyone can read the rules under Settings, General, and Changes keeps the old ones. And whoever has access to the server itself can read everything.

**Invitations** are links that you send yourself, because the server does not send mail. A link works once, for 7 days. Someone who forgot their password gets a new link the same way. Whoever opens a link gets in, so send it to that person only; under Changes you can see who made which link, and who changed an email address.

**Sign-ins**, in the same list of settings, shows for a year who signed in, from which address and on which device, and attempts that failed: wrong passwords, addresses without an account, accounts that are turned off. It is for whoever may see Changes, also while you are still alone. Of each kind at most 60 an hour are kept, so that nobody can fill your disk with it. Behind a proxy or tunnel of your own, set `TRUST_PROXY`, or every line shows the address of the proxy.

**Roles** say what someone may do. There are four, and you can add your own from the same permissions:

| Role | May do |
|---|---|
| Owner | Everything, including single sign-on |
| Admin | Everything with the assistant, and manage people, roles, look and rules, and see usage, changes and sign-ins |
| Member | Everything with the assistant: tasks, browser, code, pictures, talking, connected services, choosing a model |
| Guest | Conversations, memories, files and searching the web |

Nobody can give or take more than they have themselves. Services in the network of the server can only be connected by owners of your own organization, or a role to which you gave that.

**Look and mascot.** Choose colours, one of the mascots or your own logo, and a name for the assistant. The app makes sure that texts stay readable in the light and the dark version, whatever colours you choose.

**Rules and limits.** Instructions that count for everyone, the models people may use, the model to start with, and a limit in dollars per person per month. That limit goes by the public price list: live talking counts as 10 cents a minute, and dictation and models without a known price do not count. A live conversation counts once it ends.

**For everyone.** Under Settings, For everyone, you set things up once for the whole organization. That also works while you are still alone.

- **What to know:** pages about your organization, such as who does what, products and agreements. The assistant of everyone uses them in every conversation, in live talking and in the notes of meetings. Long pages it opens when it needs them. Everyone can read them under Settings, General, so leave out what not everyone may know.
- **Skills:** how certain work is done with you. Someone can make their own version, and then that one counts for them.
- **Routines:** what the assistant does on a schedule. It runs for each person apart, with their own mail, calendar and files, and only they see the result. You choose whether it is on for everyone, or whether people turn it on themselves; anyone can pause it. Every person's run uses the model, so ten people cost ten times as much. They start a few seconds after each other.
- **Routines for meetings:** what is made of a recording and where it goes, for everyone to choose when they record. People see only the names of the places, never the key or the full address. For a connected service it uses the connection of the person who records, so each of them connects that service first.

This needs a role that may change the rules, and for routines also the right to use tasks, meetings or connected services yourself. Changes shows who changed what.

**More organizations on one server.** You, who run the server, can add organizations under Settings, Organizations. Each has its own people, roles, look, rules and sign-in, at the address `https://your-address/#/at/short-name`. All of them use the provider keys in your `.env`, so you pay for all of them. You see what each one costs, also of people who were removed since, and can set the most that everyone in it together may use in a month.

### Single sign-on

People can sign in with their account at Microsoft Entra ID, Google Workspace, Okta, Auth0, Keycloak or another service that speaks OpenID Connect. SAML does not work. Set it up under Settings, Single sign-on:

1. Register a web application at your service, with the redirect address that is shown there.
2. Fill in the address of the service (the issuer), the client ID and the client secret. For Microsoft that address has the id of your own tenant in it: `https://login.microsoftonline.com/<tenant-id>/v2.0`. The server checks it when you turn it on. At Google, choose "Internal" for the app, so that only accounts of your organization can use it. Personal Google accounts get in only with a Gmail address that you invited.
3. Choose who gets in. People you invited get in when the service gives the same email address. A service can say that it did not check an address, and then it does not count; use only a service where people cannot make up their address. You can also let everyone in with an address at your own domain, and let groups decide the role. When the service says nothing about groups, everyone keeps the role they have, and Changes says so.

"Only single sign-on, no passwords" turns passwords off for everyone but owners. When you turn that on, people who are signed in with a password have to come in through the service within 30 days. Someone who leaves the organization keeps their devices signed in for 30 days at most; turn off their account to stop that at once. When you leave passwords on, someone can also choose one under Settings, Account, and still use that after they left, so turn off accounts there. Whoever controls the sign-in service can get in as anyone in the organization. Your own account, which runs the server, is only linked when you saved these settings yourself.

This was tested with a stand-in service, and not yet with a real account at one of these companies.

## Use it on your phone

The app is only reachable from the server itself until you change that. Notifications and installing it as an app need https. Two ways to get there:

- **Private network:** install [Tailscale](https://tailscale.com) on the server and your phone, then run `tailscale serve --bg 8080`. Nothing is open to the internet.
- **Your own domain:** point it at the server, open ports 80 and 443, set `DOMAIN` in `.env`, and run `docker compose --profile https up -d --build`.

Then open the address on your phone and add it to the Home Screen. On an iPhone or iPad, do that from Safari's share menu before you turn on notifications.

This is enough for most people. There are also [real apps for Android and iPhone](#android-and-apple-apps), but they are not in an app store: you build them yourself, and they need the https address too.

## What leaves your server

- Your messages, attached images and PDFs, memories and tool results go to the provider of the model you choose. With a local model they stay with you.
- Search queries go to the search engines that the included SearXNG uses, without an account.
- Descriptions of pictures go to the provider in `IMAGE_MODEL`.
- Recordings you have written out go to the provider in `AUDIO_MODEL`, or else to OpenAI or OpenRouter, whichever key you set. So does the sound of a meeting you record. Its transcript goes to the model you chat with, for the notes, and then to the places in its routine.
- During live talking, the sound of your microphone goes to the voice service all the time, together with your memories, goals, instructions and the recent part of the conversation. Turn the microphone off in the talk screen to send silence.
- The text of a spoken update goes to the same voice service as live talking, to make the sound. With `READ_MODEL=off` it does not.
- Dictated speech goes to OpenAI if you set its key, or to the server in `SPEECH_BASE_URL`. Answers are read aloud with the voices of your phone or computer; some of those work through the internet.
- With single sign-on, the service you chose sees who signs in and when.
- Websites the browser opens see your server's address, like any visitor's.
- Notifications pass through the push service of your browser, encrypted. In the Android and Apple apps they pass through Google's Firebase, and for iPhones also through Apple, which can read them.

Everything else stays in the Docker volumes `db` and `spaces`. Connector sign-ins, the keys in routines for meetings, the secret of single sign-on and the cookies of the assistant's browser are stored unencrypted in the `db` volume, so protect your backups.

## Good to know about safety

An assistant that reads web pages can come across text that tries to give it orders. It is told to ignore that, but no model does so perfectly. These limits do not depend on the model:

- Tools from connectors and the tool to delete files ask for your approval, until you choose otherwise.
- A routine for meetings uses the one tool you chose in it without asking, and besides that only tools of the same service that read. So choose one that makes something new, not one that changes or deletes. What is said in a meeting could try to steer what is done with that tool. A routine for meetings that is set up for everyone does this too with the connection of whoever records with it.
- Code and the file tools can change or remove files in the workspace without asking. What they replace or delete can be put back for 30 days, under Files. Conversations, memories and goals that are deleted can be put back for 30 days too, unless you delete them for good there. This leaves out folders such as `node_modules` and `.git`, covers files up to 50 MB and uses at most 2 GB per person (`VERSIONS_MB`); when that is full, the oldest versions go first. Files beyond 70% of that space cannot be put back, so raise it if you keep more.
- Web pages can only be opened at public addresses, not inside your network.
- During a check-in it gets only tools that read, plus its own memories and goals. A connector's tool is included only if the connector marks it as read-only and you set it to "Always".
- Code runs in a separate container without internet access, keys, access to your conversations or a way to other services on this machine. The app refuses requests from there.
- In the browser, the first click or typing on each site in a conversation asks you first, unless you choose "Always allow". Sending a form asks every time, and so does every button that does not clearly only show something, such as "Next" or "Show more". Pressing Enter in a text field, choosing words such as "Cancel" or a price from a list, and ticking a box that is not part of a form or a filter ask too; a search does not. Links, tabs, suggestions and what folds open ask when their text is about ordering, paying, sending, deleting or confirming, or when the page put an action on them. A link that does not ask is followed by its address, so a script behind it does not run. Keys are not used to choose in lists. What a script attached later to a list, a tab, a suggestion, or a box in a form with a button cannot be seen. The card shows the button the server found on the page. The card also shows what is filled in on that form. If the button, a field or a price on the page changed since you were asked, nothing happens, and nothing else is done on the page while you decide. The server knows these words in the languages of the app, so a link in another language can be missed. Anything else that can be clicked asks, also in another language. Opening an address that looks like it does something, such as one with "confirm" or "delete", asks as well, unless you gave that address yourself.
- The assistant cannot fill in fields that a site marks as password, code or card details. What you type there, and anything that looks like a card number, is taken out of what it reads.
- The browser runs in its own container. Its only way out is a proxy that refuses addresses in your own network.
- Helpers and check-ins cannot do anything that needs approval.
- Tasks, check-ins and helpers together stop at $5 a day, until you change that under Settings, Usage. For models without a known price, such as your own, the limit is 5 million tokens. A picture without a known price counts as 10 cents, and so does a minute of a spoken update. Dictation, and what the voice service charges for live talking, are not in the amounts; the usage page shows how long you talked.
- Every account has a database and a folder of its own. A program that the assistant runs only sees the files of the person it works for. On a kernel from 2022 or later (5.19), the kernel itself keeps it inside that folder and the places for passing files, which are emptied after it; on an older one only the secret names of the folders do. Programs run one at a time, and whoever waited longest since their last one goes first. Everyone does share the memory, the processor and the disk. Nobody has a limit for files of their own: programs stop when less than 500 MB is left, for everyone. So for groups that must not trust each other at all, use a server for each.
- The app keeps the last 30 conversations you opened on your device, so you can read them without a connection. Signing out removes them.
- To show usage in money, the server fetches the public price list of OpenRouter once a day. Nothing about you goes along. Set `PRICES_URL=off` to leave it out.
- The link of your calendar is a key to read it. It is kept in the database and never given to the model.
- The app does not load images from addresses in answers.

Remembering things and planning tasks do not ask first either. Text on a page or in a mail could therefore try to plant something that lasts longer than its conversation. What was remembered is shown under the answer, and Memory and Tasks list everything, so look there when something seems odd. To be asked each time, set those subjects to "Ask me first".

Reading web pages does not ask first, so text could still leave through an address the assistant opens. If you work with very sensitive information, set "Read a web page" to "Ask me first" under Settings, What I may do. That also covers downloads and the browser. Search words go to the search engines; set "Search the web" to "Ask me first" too if they may not see them.

## How it behaves

[docs/behavior.md](docs/behavior.md) lists what was taken from the behavior of Muse, dots and Grok, where it lives in the code, and what is still missing. The instructions themselves are in `server/src/prompt.ts` and the built-in skills in `server/src/skills.ts`.

## Languages

The texts are in `languages/`, one file per language, with the English text as the key. In the web client, write a new text as `t('Your text')` and add it to every file; the build refuses a text that is missing, and a test checks that all languages are complete. Messages the server sends are under `server`, and stay in English in the API. To add a language, add its file and its name in `languages/translate.mts`.

## Local models

A model server on the same machine, such as Ollama, works through `CUSTOM_BASE_URL`. Two things to set:

- The assistant's instructions and tools need about 6,000 tokens, and Ollama silently cuts off what does not fit. Start it with `OLLAMA_CONTEXT_LENGTH=32768` or more, and set `CUSTOM_CONTEXT=32768` in `.env` to the same number.
- Choose a model that supports tools.

## Maintenance

Update:

```sh
git pull && docker compose up -d --build --pull always
```

With your own domain, add `--profile https` after `docker compose`.

Make a backup:

```sh
docker compose stop app
docker run --rm -v aissistent_db:/db -v aissistent_spaces:/spaces -v "$PWD":/out alpine tar czf /out/backup.tgz /db /spaces
docker compose start app
```

Put a backup back. This replaces everything that is there now:

```sh
docker compose down
docker compose up --no-start
docker run --rm -v aissistent_db:/db -v aissistent_spaces:/spaces -v "$PWD":/in alpine sh -c "find /db /spaces -mindepth 1 -delete && tar xzf /in/backup.tgz -C /"
docker compose up -d
```

A backup from the version without accounts has your files under another name. For that one, use this as the third command:

```sh
docker run --rm -v aissistent_db:/db -v aissistent_spaces:/spaces -v aissistent_workspace:/files -v "$PWD":/in alpine sh -c "find /db /spaces /files -mindepth 1 -delete && tar xzf /in/backup.tgz -C /"
```

The app then moves them to the right place when it starts. This needs the line with `workspace` in `compose.yaml`.

Keep a copy of your `.env` file too; it is not in the backup.

Before an update changes the database, it saves a copy as `assistant.db.before-v…` in the `db` volume, in place of the previous one. To go back to the version from before an update, check out the old code and run `docker compose up -d --build`. Only when the app then says in its log that a database was made by a newer version, add `PUT_BACK_COPY=1` to `.env` and run it again. Each database that is too new, also those of other accounts, is then replaced by its copy, and kept beside it with `.newer` behind its name. What happened since the update is not in the copy. Take the line out again afterwards.

Versions without accounts do not know that line. For those, put the copy back yourself:

```sh
docker compose down
docker run --rm -v aissistent_db:/db alpine sh -c "rm -f /db/assistant.db-wal /db/assistant.db-shm && cp /db/assistant.db.before-v* /db/assistant.db && chown 1000:1000 /db/assistant.db"
docker compose up -d --build
```

**Coming from the version without accounts?** Everything you had becomes yours at the first start, and you keep signing in as before. Your files are copied from the volume `workspace` to `spaces`, so there has to be room for them twice. The old volume is not used after that; it is only needed to go back to the old version, which has your conversations but not the files that changed since. Once you are happy with the new version, take the line with `workspace` out of `compose.yaml` in both places and run `docker volume rm aissistent_workspace`.

Changing `ASSISTANT_PASSWORD` signs out all your own devices. When something does not work, look at `docker compose logs app`.

## When something does not work

Start with `docker compose ps` and `docker compose logs app`.

| What you see | What to do |
|---|---|
| `Set SEARXNG_SECRET in .env` | Fill it in with the output of `openssl rand -hex 32`. |
| An error about `gateway_mode_ipv4` or a network | Docker is older than 28. Update Docker. |
| `range of CPUs` when starting | The machine has fewer processors than `SANDBOX_CPUS`. Set it to a lower number. |
| `No model provider is configured yet` in the log | There is no key in `.env`. Add one and run `docker compose up -d`. |
| The app opens, but every answer fails | Look at the message in the conversation. Most often the key has no credit or is wrong. |
| No microphone, no notifications, or it cannot be installed on a phone | You opened it without https. See [Use it on your phone](#use-it-on-your-phone). |
| No certificate for your domain | The DNS record must point to this server, and ports 80 and 443 must be open, also in the firewall of your provider. Look at `docker compose --profile https logs https`. |
| A recording is not written out | That needs a key for OpenAI or OpenRouter, or `AUDIO_MODEL`. A recording that you attach can be 20 minutes at most, and OpenAI does not take AAC or FLAC. |
| Someone cannot sign in any more | Make a new link for that person under Settings, People and roles. You always get in with the password in `.env`, with "I run this server" on the sign-in screen. |
| The disk is full after some updates | `docker builder prune` clears old build files. It does not touch your data. |
| You forgot the password | It is in `.env`, as `ASSISTANT_PASSWORD`. |

If that does not help, [open an issue](https://github.com/Fresh-Kiwi-NL/aissistent/issues) with the version of Docker and the lines from the log. Take keys, names and addresses out first.

## Development

Node 22.19 or newer.

```sh
cd server && npm ci && npm run dev      # API on port 8080, reads ../.env
cd web && npm ci && npm run dev         # client with live reload, on port 5173
cd web && npm run build                 # the client tests need this, and are skipped without it
cd server && npm run check && npm test  # tests use a stand-in model, no key needed
CHROMIUM_PATH=/path/to/chrome npm test                    # also tests the browser
```

GitHub runs the same checks and builds all containers for every change (`.github/workflows/ci.yml`).

Running code only works when the server and the sandbox share a folder: set `SPACES_DIR` for both, or use the containers.

| Folder | What it is |
|---|---|
| `server/` | The API, the engine that runs the work, and the model providers (`src/providers`) |
| `web/` | The client for phone and desktop. The mascot, a talking kiwi, is `Mascot.tsx` and `mascot.css` |
| `web/android/`, `web/ios/` | The Android and Apple apps around that client |
| `sandbox/` | The container where code runs |
| `browser/` | The container with the browser |

## Android and Apple apps

The projects are in `web/android` and `web/ios`, and contain the same client as the browser. What they add is recording a meeting with the screen off or while you use another app, and native notifications. They are not in an app store. GitHub can build the Android app in your own copy of this repository; the iPhone app needs a Mac with Xcode. [docs/apps.md](docs/apps.md) says how to build them and turn on notifications.

Both apps are built automatically for every change to them, but have not been tried on real phones yet. Downloading files does not work in them.

### For your own client

The web client only uses the public API under `/api/v1`, with a bearer token from `POST /login`. The whole API is described in OpenAPI format at `/api/v1/openapi.json`. The client already asks for a server address when it runs inside a [Capacitor](https://capacitorjs.com) app, and the server accepts requests from such apps.

What the server does for apps:

- **Notifications** through Firebase, which reaches both Android and Apple devices. An app registers with `POST /push` and `{"type": "fcm", "token": "…"}`, where the token is its Firebase installation ID.
- **Bad connections.** A message with a `clientId` that was sent before is not carried out twice.
- **Long conversations** come in pages.

## Settings in `.env`

[.env.example](.env.example) explains each setting. After a change, run `docker compose up -d`, with `--profile https` after `docker compose` if you use your own domain. The ones you need most:

| Setting | What it is |
|---|---|
| `ASSISTANT_PASSWORD` | Your password for signing in, at least 12 characters |
| `SEARXNG_SECRET` | Any long random text, for the search engine that is included |
| `TZ` | Your time zone, for reminders and scheduled tasks |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY` | One or more; you choose the model in the app |
| `CUSTOM_BASE_URL` | Your own model server, see [Local models](#local-models) |
| `DEFAULT_MODEL`, `IMAGE_MODEL`, `AUDIO_MODEL`, `LIVE_MODEL` | The model to start with, to make pictures, to write out recordings and to talk with |
| `DOMAIN` | Your domain name, for https with an automatic certificate |
| `TRUST_PROXY` | `yes` when a proxy or tunnel of your own is in front |

## How mature is it?

This is a young project, so keep backups. Every change is tested automatically, with a stand-in for the AI models and other services. That does not show everything, so this is what has been used for real:

| | |
|---|---|
| Used in practice | Chatting, web search, the browser and running code with OpenAI, and live talking with OpenAI on an Android phone |
| Little or no real use yet | Anthropic and OpenRouter, writing out recordings and meetings, dashboards, spoken updates, single sign-on, Google services, iPhones, the Android and Apple apps |

Reports of what works and what does not are welcome.

## Contributing

Issues and pull requests are welcome. For something large, open an issue first. Run the checks under [Development](#development) before you send a pull request, and write new screen texts as described under [Languages](#languages).

Did you find a security problem? Do not open a public issue. Report it privately with "Report a vulnerability" on the [Security page](https://github.com/Fresh-Kiwi-NL/aissistent/security).

## License

Copyright (C) 2026 Fresh Kiwi NL. Aissistent is free software under the [GNU Affero General Public License, version 3](LICENSE) (AGPL-3.0-only).

You may use it for anything, also in a company, and change it as you like. When you pass on copies, or let other people use a version you changed over a network, you have to offer those people the source code of that version under the same license.

The file `browser/seccomp.json` comes from the [Playwright](https://github.com/microsoft/playwright) project, under the Apache License 2.0.
