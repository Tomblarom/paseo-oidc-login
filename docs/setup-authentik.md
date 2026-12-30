# Authentik

Tested with authentik 2026.11. Menu names can differ in other versions. Replace
`paseo.example.com` and `id.example.com` with your own names. All steps are in the admin interface.

1. **Directory → Groups → New Group** `paseo-users`, and add the people who may sign in.
2. **Applications → Applications → New Application**. Application name `Paseo`, slug `paseo`.
3. Choose a provider: **OAuth2/OpenID Provider**.
4. Configure the provider:
   - **Authorization flow:** the implicit-consent or explicit-consent flow you use for other
     applications.
   - **Client Type:** Confidential. Keep the **Client ID** and copy the **Client Secret** into the
     secret file ([README, step 5](../README.md#5-store-the-client-secret-in-a-file)).
   - **Grant Types:** **Authorization Code** is the only one the plugin uses. Untick the others.
   - **Redirect URIs:** **+ Add entry**, keep **Strict** and **Authorization**, and enter
     `https://paseo.example.com/signin/callback` in the **URL** field of that entry (not in
     *Logout URI* below it).
   - **Signing Key:** keep a certificate selected, for example *authentik Self-signed Certificate*.
     **Without one, authentik signs with the client secret, which the plugin refuses.**
   - **Advanced protocol settings → Subject mode:** keep **Based on the User's hashed ID**. The
     subject identifies the person; a user name or e-mail address can change or be reused.
   - **Advanced protocol settings → Scopes:** `openid`, `profile` and `email`, which are
     preselected. The default `profile` mapping sends the group names as `groups`.
5. Bindings are optional. Binding the group to the application additionally stops others at
   authentik. The plugin checks the group either way.
6. Review and create the application.

In the plugin's settings:

| Setting | Value |
| --- | --- |
| Issuer URL | `https://id.example.com/application/o/paseo/` (shown on the provider as *OpenID Configuration Issuer*) |
| Client ID | the one from step 4 |
| Groups claim | `groups` |
| Groups | `paseo-users` |

Passkeys and a second factor are part of the authentication flow; the plugin needs nothing for
them. With **The provider must ask again each time** on, authentik asks again even while you are
still signed in there.
