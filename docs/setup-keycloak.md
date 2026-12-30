# Keycloak

Tested with Keycloak 26.8. Menu names can differ in other versions. Replace
`paseo.example.com` and `id.example.com` with your own names.

1. Pick the realm your people are in.
2. **Clients → Create client.** Client type **OpenID Connect**, Client ID `paseo`. **Next.**
3. Switch **Client authentication** on. Leave **Standard flow** on and the other flows off.
   **Next.**
4. **Valid redirect URIs:** `https://paseo.example.com/signin/callback`, exactly, without a
   wildcard. **Save.**
5. **Credentials** tab: copy the **Client secret** into the secret file
   ([README, step 5](../README.md#5-store-the-client-secret-in-a-file)).
6. **Client scopes** tab → `paseo-dedicated` → **Configure a new mapper** → **Group Membership**.
   Name `groups`, Token Claim Name `groups`, **Full group path off**, **Add to ID token** on.
   **Save.** With the full path on, the group is called `/paseo-users` instead of `paseo-users`.
7. **Groups → Create group** `paseo-users`, and add the people who may sign in
   (**Users → a user → Groups → Join Group**).

In the plugin's settings:

| Setting | Value |
| --- | --- |
| Issuer URL | `https://id.example.com/realms/<realm>` |
| Client ID | `paseo` |
| Groups claim | `groups` |
| Groups | `paseo-users` |

**Leave the subject (`sub`) as Keycloak sends it**, the user's generated ID. Do not map a user name
or e-mail address onto it: the subject identifies the person, and those can change or be reused.

Passkeys and a second factor are part of the realm's authentication flow; the plugin needs nothing
for them. With **The provider must ask again each time** on, Keycloak asks again even while you are
still signed in there.
