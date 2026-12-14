import { useAuthConfig } from "@talos/client/boot";
import { APP_SERVICE_NAMES, passwordLinkCommands } from "@talos/client/lib/text";
import { useTranslation } from "react-i18next";
import { CommandBlock } from "@/components/command-block";

/**
 * On a server that sends no email (ADR 0158), the one way in for its owner, who has no owner above them to ask: a
 * new-password link made on the server itself, under the service name the server says it runs as, or under both it
 * has had, with which to pick.
 */
export function OwnerPasswordCommand({ email }: { email: string }) {
  const { t } = useTranslation();
  const commands = passwordLinkCommands(email, useAuthConfig().data?.composeService);
  const [current, old] = APP_SERVICE_NAMES;
  return (
    <>
      <p className="auth__fine">{t("auth.forgotHere.server")}</p>
      {commands.map((command) => (
        <CommandBlock key={command} command={command} labelled />
      ))}
      {commands.length > 1 && <p className="auth__fine">{t("auth.forgotHere.which", { current, old })}</p>}
      {/* An install made as the administrator keeps its .env to root: without sudo, Compose can't read it. */}
      <p className="auth__fine">{t("auth.forgotHere.sudo")}</p>
    </>
  );
}
