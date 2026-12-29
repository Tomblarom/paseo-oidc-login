import type { PluginClientContext, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { OidcSettings } from "./client/settings";

export default function contribute(client: PluginClientContext) {
  return client.addSettingsScreen({
    id: "oidc",
    title: "OIDC Login",
    icon: "KeyRound",
    Component: (props: PluginSurfaceProps) => (
      <OidcSettings {...props} locale={client.i18n.locale} />
    ),
  });
}
