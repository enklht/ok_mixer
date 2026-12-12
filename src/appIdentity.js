import GioUnix from "gi://GioUnix";

export function resolveStreamIdentity(
  stream,
  resolveDesktopApp = (id) => GioUnix.DesktopAppInfo.new(id),
) {
  const applicationId = stream.get_application_id?.() || null;
  const appId =
    applicationId === null ? null : applicationId.replace(/\.desktop$/, "");
  let desktopApp = null;
  if (applicationId !== null) {
    try {
      desktopApp = resolveDesktopApp(`${appId}.desktop`);
    } catch {
      // Streams can outlive their installed desktop entry.
    }
  }

  return {
    key: applicationId !== null ? `app:${appId}` : `stream:${stream.get_id()}`,
    appId,
    name:
      desktopApp?.get_display_name?.() ||
      stream.get_name?.() ||
      "Audio application",
    description: stream.get_description?.() || "",
    iconName: stream.get_icon_name?.() || "audio-volume-high-symbolic",
    gicon: desktopApp?.get_icon?.() || null,
  };
}

export function compareAppIdentities(a, b) {
  const nameA = a.name.toLowerCase();
  const nameB = b.name.toLowerCase();
  if (nameA < nameB) return -1;
  if (nameA > nameB) return 1;
  if (a.key < b.key) return -1;
  if (a.key > b.key) return 1;
  return 0;
}
