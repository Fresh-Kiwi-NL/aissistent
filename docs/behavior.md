# Behavior, and where it comes from

The goal is an assistant that does what Meta's Muse, OpenAI's dots and Grok do. To find out how they work, we read the prompts that are public and what the makers say about their products. We used them to decide what the assistant should do. All instructions in this repository are written for this project; nothing is copied.

## Sources

| Source | Status |
|---|---|
| [xai-org/grok-prompts](https://github.com/xai-org/grok-prompts) | Published by xAI, under AGPL-3.0. Copying text from it would put conditions on this project. |
| [asgeirtj/system_prompts_leaks](https://github.com/asgeirtj/system_prompts_leaks): `Meta/muse-agent`, `OpenAI/dots`, `xAI/grok-bot` | Collected by others, not confirmed by the makers. They may be incomplete or out of date. |
| [Introducing dots](https://openai.com/index/introducing-dots) | OpenAI's own description. |

## What we took over

| Behavior | Seen in | Here |
|---|---|---|
| Finish the work, decide small things, ask only when it matters | All three | `prompt.ts`, "Doing the work" |
| Check facts, never claim something that did not happen | All three | `prompt.ts`, "Being right" |
| Draft first; approval covers one action; a decline is final | Grok Bot, dots | `prompt.ts`, plus approvals enforced by the server |
| Share only what the other person needs | Muse | `prompt.ts`, "Acting for the user" |
| Do not promise to watch something without a real schedule | Muse, Grok Bot | `prompt.ts`, "Later and in the background" |
| Goals with a next step, history and what they wait for | Muse goals, dots action items | `goals.ts`, Tasks page |
| Looking for something useful by itself, silent otherwise | dots, Muse | `checkins.ts`, off until you turn it on |
| Keeping memories up to date afterwards | Muse, dots | A short request after each answer (`server/src/learn.ts`), and part of each check-in |
| Written ways of working that can be learned | Muse, dots, Grok Bot | `skills.ts`, Settings |
| Questions with answers to tap | Grok Bot | `ask_user` tool |
| Adding something while it works | Our own choice, so you never have to wait | Queued messages in `engine.ts` |
| Searching earlier conversations | dots | `recall.ts` |
| Using websites, with the user taking over for passwords and payment | All three | `browser.ts`, `browser-proxy.ts`, `BrowserSheet.tsx` |
| Several helpers on one job | Muse, Grok Bot | `delegate` in `engine.ts` |
| Talking | dots, Grok | `live/`, `Live.tsx`; in turns: `speech.ts`, `Talk.tsx` |
| Signing in to services | All three | `oauth.ts` |
| Making pictures | Grok | `images.ts`, `create_image` tool |
| Writing out recordings | Our own choice | `audio.ts`, `transcribe_audio` tool |
| Dashboards that are kept up to date and read aloud | Our own choice | `dashboards.ts`, `prompt.ts` (`dashboardMessage`), `Dashboards.tsx`, `aloud.tsx` |
| Spoken updates, with a button in the notification | Our own choice | `updates.ts`, `live/reader.ts`, `prompt.ts` (`spokenMessage`), `Listen.tsx` |
| Recording meetings, and passing on the result | Our own choice | `meetings.ts`, `recorder.ts`, `Meetings.tsx` |
| Background, skills and routines set up once for a whole organization | Our own choice | `shared.ts`, `Shared.tsx` |
| Reacting to something outside | Our own choice | Tasks with an address, `fireHook` in `tasks.ts` |
| Bringing memories over from another assistant | Muse | Memory page |

## What we left out

- Names, personalities and branding of the other products.
- Rules that only make sense for their company, such as political positions and content policies. The model you choose has its own.

## Still missing

- Phone calls to other people. That needs an account and a number at a phone service, and an address the service can reach.
- Paying by itself. The assistant prepares an order and you pay in the browser, so no card details are stored.
- Uploading and downloading files in the browser.
