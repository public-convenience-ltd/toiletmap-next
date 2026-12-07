---
title: Privacy Policy
description: How the Toilet Map handles information about visitors and contributors.
---

Last updated: 7 December 2026

The Toilet Map is run by Public Convenience Ltd. This page explains what we collect, who handles it for us and how long we keep it. The app has its own [app privacy policy](/app/privacy).

## What we collect

- **When you visit**: your browser sends us your IP address and the pages you ask for. We use your IP address briefly to stop too many requests coming from one place. We only use cookies to keep you signed in.
- **When you sign in**: Auth0 holds your email address and name. When you add or change a toilet, we store your contributor name and account ID with the change. We don't show them publicly: only our moderators see them.
- **When we check a change first** (for example, if you're not signed in): we store the change with your IP address, so we can spot misuse.
- **When you send a message**: we store your message, the page you sent it from and your email address if you give one, so we can reply. We use your IP address briefly to limit how many messages can be sent, but we don't store it.
- **When you let the site use your location**: it stays in your browser. The map asks our server and OpenStreetMap for the area around you, and our request logs include that area for a short time.
- **When you search for a place**: our server sends the text you type to the search services below. We don't log what you search for.

## Who handles it for us

- **Cloudflare** runs the website and our API, so it handles every request, including your IP address. Its logs of requests are kept for a short time.
- **Supabase** hosts our database: toilets, their edit history, changes waiting to be checked and messages.
- **Auth0** runs sign-in: your email address, name and sign-in details.
- **Slack** alerts our moderators with counts of changes to check, messages and removed toilets, and links to the toilets. It never gets your messages, name, email address or IP address.
- **Plausible** (only when we switch it on) counts visits without cookies. It gets the page you viewed and the site that sent you, through our server. It uses your IP address and browser only to make a count that changes every day.
- **postcodes.io** and **OpenStreetMap Nominatim** find places and postcodes. They get the text you search for, from our server, not from your browser.
- **OpenStreetMap** provides the map images. Your browser loads them directly, so OpenStreetMap gets your IP address and the area of the map you look at.
- **Google Fonts** provides the site's font. Your browser loads it directly, so Google gets your IP address. Some blog posts show images hosted by GitHub and Wikimedia, which get your IP address the same way.
- **Gmail** (Google) holds our email inbox, including any email you send us.

Some of these services store data outside the UK, under the safeguards the law requires.

## How long we keep it

- IP addresses stored with changes we check first: 30 days.
- Changes we reject: 180 days after we reject them. Changes we accept become part of the edit history.
- Messages: 12 months.
- Toilets and their edit history: for as long as the map runs, so we can see how each record changed. We can remove your name from them if you ask.
- Your sign-in account: until you ask us to delete it.

## Why we use your information

We use it because we have a legitimate interest in running an accurate, public map of toilets. That means keeping the data correct, protecting it from misuse and replying to messages. We only collect what that needs, and we keep it only for the times above. A contributor's full email address will never be disclosed or shared.

## Your rights

If you'd like to know what we've stored about you, or ask us to forget you, or to let us know about something you'd like changed please drop us a line at [gbtoiletmap@gmail.com](mailto:gbtoiletmap@gmail.com). If you'd like to exercise any of your rights under the GDPR that's the address to use. Please email us for these requests rather than using the contact form. You can also object to how we use your information, or complain to the Information Commissioner's Office ([ico.org.uk](https://ico.org.uk)).
