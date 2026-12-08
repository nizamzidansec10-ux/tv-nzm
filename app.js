function parseM3U(content) {
  const lines = content.split(/\r?\n/);
  const result = [];
  let pendingMeta = null;
  let pendingRef = "";
  let pendingUa = "";

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith("#EXTINF:")) {
      const groupMatch = line.match(/group-title="([^"]*)"/i);
      const logoMatch = line.match(/tvg-logo="([^"]*)"/i);
      const commaIndex = line.lastIndexOf(",");
      const name =
        commaIndex !== -1 ? line.slice(commaIndex + 1).trim() : "Channel TV";

      pendingMeta = {
        name: name || "Channel TV",
        group: groupMatch && groupMatch[1] ? groupMatch[1].trim() : "Umum",
        logo: logoMatch && logoMatch[1] ? logoMatch[1].trim() : "",
      };
      pendingRef = "";
      pendingUa = "";
    } else if (line.toUpperCase().startsWith("#EXTVLCOPT:")) {
      const opt = line.slice(line.indexOf(":") + 1);
      const eq = opt.indexOf("=");
      if (eq !== -1) {
        const key = opt.slice(0, eq).trim().toLowerCase();
        const val = opt.slice(eq + 1).trim().replace(/^"|"$/g, "");
        if (key === "http-referrer" || key === "http-referer") pendingRef = val;
        if (key === "http-user-agent") pendingUa = val;
      }
    } else if (!line.startsWith("#")) {
      result.push({
        id: `${result.length}-${line}`,
        name: pendingMeta ? pendingMeta.name : `Channel ${result.length + 1}`,
        group: pendingMeta ? pendingMeta.group : "Umum",
        logo: pendingMeta ? pendingMeta.logo : "",
        url: line,
        ref: pendingRef,
        ua: pendingUa,
      });
      pendingMeta = null;
      pendingRef = "";
      pendingUa = "";
    }
  }

  return result;
}