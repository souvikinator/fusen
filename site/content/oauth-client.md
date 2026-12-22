---
title: Use your own OAuth client
linkTitle: Your own OAuth client
group: Sharing
weight: 60
lead: "For source builds and company accounts: let fusen log in to Cloudflare and GitHub through a client you made."
description: "Create your own Cloudflare and GitHub OAuth clients for fusen, step by step with screenshots: the exact scopes, the PKCE redirect, device flow, and how to fix login errors."
---

To share on Cloudflare or as a gist, fusen logs in to those services. It does that through an
"OAuth client": a small app entry that tells Cloudflare or GitHub who is asking. fusen comes with
its own. You need to make your own in two cases:

- You **built fusen from source**. A source build doesn't include fusen's clients.
- Your **company** only lets its own apps log in.

It takes a few minutes for each service. Make the client with the steps below, then give fusen its
ID once:

```bash
fusen connect cloudflare --client-id <id>
fusen connect gist --client-id <id>
```

fusen logs you in through that client, and remembers the ID once the login works. To go back to
fusen's own client, run the same command with `--client-id default`.

## Cloudflare

<ol class="steps">
<li>

### Open OAuth clients

Go to `https://dash.cloudflare.com/<account id>/oauth-clients` and press **Create client**.

</li>
<li>

### Configure the client

{{< shot name="oauth-cloudflare-client" alt="Cloudflare's Configure OAuth client form: name fusen, Response Type Code, Grant type Authorization Code and Refresh Token, Token Authentication Method None (PKCE), redirect URL http://localhost:8976/oauth/callback" >}}

| Field                           | Set it to                                       |
| ------------------------------- | ----------------------------------------------- |
| **Client Name**                 | Anything, like `fusen`                          |
| **Response Type**               | Code                                            |
| **Grant type**                  | Authorization Code **and** Refresh Token        |
| **Token Authentication Method** | None (PKCE). fusen doesn't use a client secret  |
| **Redirect (Callback) URLs**    | `http://localhost:8976/oauth/callback`, exactly |

Press **Continue**.

</li>
<li>

### Pick the permission scopes

Tick these four boxes. Use the search box to find them quickly.

{{< shot name="oauth-cloudflare-scopes" alt="Cloudflare's scope picker: Workers Admin ticked, and under Account & Billing, Account Settings Read, Memberships Read and User Details Read ticked" >}}

| Scope                | Tick  | Why                                       |
| -------------------- | ----- | ----------------------------------------- |
| **Workers**          | Admin | To set up your Worker. Edit is not enough |
| **Account Settings** | Read  | To read your account                      |
| **Memberships**      | Read  | To list your accounts                     |
| **User Details**     | Read  | To show which login you used              |

Press **Continue**, leave the optional scopes as they are, and press **Create client**.

</li>
<li>

### Give fusen the client ID

Copy the **Client ID** and run:

```bash
fusen connect cloudflare --client-id <id>
```

Cloudflare then asks you to allow 5 permissions: the four above, plus one that keeps you logged
in.

</li>
</ol>

## GitHub

<ol class="steps">
<li>

### Create an OAuth app

Go to **Settings → Developer settings → OAuth Apps → New OAuth App**.

</li>
<li>

### Fill in the form

{{< shot name="oauth-github" alt="GitHub's Register a new OAuth app form: name fusen, a homepage, redirect URI http://localhost/, Enable Device Flow and Expire user access tokens ticked" narrow="true" >}}

- **Name** and **Homepage URL**: anything.
- **Callback URL**: `http://localhost/`. fusen doesn't use it, but GitHub wants one.
- Tick **Enable Device Flow**. This one matters.
- **Expire user access tokens** can stay ticked.

</li>
<li>

### Give fusen the client ID

Press **Register application** and copy the **Client ID**. You don't need a client secret. Then
run:

```bash
fusen connect gist --client-id <id>
```

</li>
</ol>

## Check it

Run `fusen doctor`. It shows whether gists and your Worker are ready.

If a login fails, find what you see in this table:

| What you see                                    | What to do                                                                                                |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| "unknown OAuth client" and your ID              | The ID is wrong, or the client was deleted. Copy the **Client ID** from the client's page again.          |
| "invalid_scope"                                 | The client is missing one of the four scopes.                                                             |
| "invalid_request" and "redirect_uri"            | Set the redirect to `http://localhost:8976/oauth/callback`.                                               |
| "the port the login comes back to is busy"      | Something else uses port 8976, often an unfinished login. Close it and try again.                         |
| GitHub says device flow is disabled             | Tick **Enable Device Flow** on the app.                                                                   |
| "No access to the specified resource" on deploy | The client has Workers Edit, not Admin. Change it, run `fusen disconnect cloudflare`, then connect again. |

## Without a browser

On a server or in CI, you don't need a client at all. Set `CLOUDFLARE_API_TOKEN` (a token with
Workers Scripts Edit) or `GITHUB_TOKEN`, and fusen uses it. While one is set, fusen doesn't log in,
so `--client-id` asks you to unset it first.
