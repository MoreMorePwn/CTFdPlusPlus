/*
 * ncwsite: an icon for a CTF category, matched loosely by name, so "Binary Exploitation",
 * "binex" and "Pwn" share one, as do "Crypto" and "Cryptography", "OSINT" and "Recon".
 *
 *   window.CAVE_CATEGORY_ICON("Binary Exploitation")
 *     -> { key: "pwn", svg: "<svg ...>" }   (a generic flag when nothing matches)
 *
 * The icons are line drawings on a 24 x 24 grid in currentColor (stroke 2, round), made
 * for this theme. Rules are tried in order, so the more specific ones come first ("Web3"
 * is blockchain, not web). Names are lower-cased and punctuation becomes spaces first.
 */
(function () {
  "use strict";

  var ICONS = {
    blockchain:
      '<rect x="2.5" y="2.5" width="8.5" height="8.5" rx="1.5"/><rect x="13" y="13" width="8.5" height="8.5" rx="1.5"/>' +
      '<path d="M11 6.8h2.6a3.4 3.4 0 0 1 3.4 3.4V13"/><path d="M13 17.2h-2.6A3.4 3.4 0 0 1 7 13.8V11"/>',
    ai:
      '<path d="M11 3l1.9 5.6L18.5 10.5l-5.6 1.9L11 18l-1.9-5.6L3.5 10.5l5.6-1.9z"/>' +
      '<path d="M18.5 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/>',
    web:
      '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.8 3.3 2.8 14.7 0 18"/>' +
      '<path d="M12 3c-2.8 3.3-2.8 14.7 0 18"/>',
    pwn:
      '<path d="M12 2.8c-4.5 0-7.6 3.1-7.6 7.3 0 2.5 1.2 4.3 3 5.3V19h9.2v-3.6c1.8-1 3-2.8 3-5.3 0-4.2-3.1-7.3-7.6-7.3z"/>' +
      '<circle cx="9" cy="10.6" r="1.7" fill="currentColor"/><circle cx="15" cy="10.6" r="1.7" fill="currentColor"/>' +
      '<path d="M12 13.4l-1 1.8h2z"/><path d="M10.2 19v2.2M13.8 19v2.2"/>',
    crypto:
      '<circle cx="7.5" cy="16.5" r="4.5"/><path d="M10.8 13.2L21 3"/><path d="M17.2 6.8l2.3 2.3"/><path d="M14.8 9.2l2 2"/>',
    reverse:
      '<path d="M12.00 5.00 L13.79 2.98 L15.52 3.50 L15.89 6.18 L16.95 7.05 L19.65 6.89 L20.50 8.48 L18.87 10.63 ' +
      "L19.00 12.00 L21.02 13.79 L20.50 15.52 L17.82 15.89 L16.95 16.95 L17.11 19.65 L15.52 20.50 L13.37 18.87 " +
      "L12.00 19.00 L10.21 21.02 L8.48 20.50 L8.11 17.82 L7.05 16.95 L4.35 17.11 L3.50 15.52 L5.13 13.37 " +
      'L5.00 12.00 L2.98 10.21 L3.50 8.48 L6.18 8.11 L7.05 7.05 L6.89 4.35 L8.48 3.50 L10.63 5.13Z"/>' +
      '<circle cx="12" cy="12" r="3"/>',
    forensics:
      '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.4 15.4L21 21"/><path d="M8 10.5a2.5 2.5 0 0 1 2.5-2.5"/>',
    osint:
      '<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3.2"/>',
    stego:
      '<rect x="3" y="4.5" width="18" height="15" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="M21 15.5l-5-5-9.5 9"/>',
    mobile: '<rect x="6.5" y="2" width="11" height="20" rx="2.2"/><path d="M10.8 18h2.4"/>',
    hardware:
      '<rect x="6" y="6" width="12" height="12" rx="1.5"/><rect x="9.5" y="9.5" width="5" height="5" rx="0.5"/>' +
      '<path d="M9.5 2v4M14.5 2v4M9.5 18v4M14.5 18v4M2 9.5h4M2 14.5h4M18 9.5h4M18 14.5h4"/>',
    network:
      '<circle cx="12" cy="5" r="2.6"/><circle cx="5" cy="19" r="2.6"/><circle cx="19" cy="19" r="2.6"/>' +
      '<path d="M10.8 7.3L6.2 16.7M13.2 7.3l4.6 9.4M7.6 19h8.8"/>',
    cloud: '<path d="M7 18.5a4.6 4.6 0 0 1-.7-9.1A6 6 0 0 1 17.9 9.6a4.4 4.4 0 0 1-.4 8.9z"/>',
    game:
      '<rect x="2" y="7" width="20" height="10.5" rx="5.2"/><path d="M7 10.2v4.2M4.9 12.3h4.2"/>' +
      '<circle cx="15.5" cy="11" r="1.1" fill="currentColor"/><circle cx="18" cy="13.6" r="1.1" fill="currentColor"/>',
    code: '<path d="M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16"/>',
    shell: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M6 9l3.2 3L6 15M12 15.5h6"/>',
    misc:
      '<path d="M4 8h4.2a2.1 2.1 0 1 1 3.6 0H16v4.2a2.1 2.1 0 1 1 0 3.6V20h-4.2a2.1 2.1 0 1 0-3.6 0H4v-4.2a2.1 2.1 0 1 0 0-3.6z"/>',
    flag: '<path d="M5 21.5V3.5"/><path d="M5 4h12l-2.6 4.3L17 12.6H5"/>',
  };

  // [key, pattern] tried in order on the normalised name
  var RULES = [
    ["blockchain", /\b(block ?chain|web ?3|smart ?contracts?|solidity|ethereum|eth|evm|defi|nft|crypto ?currenc\w*)\b/],
    ["ai", /\b(ai|ml|llm\w*|machine ?learning|prompt\w*|gpt|artificial ?intelligence|neural)\b/],
    ["web", /\b(web\w*|http\w*|xss|sqli|browser|api)\b/],
    ["pwn", /\b(pwn\w*|binex|bin ?exp\w*|binary ?(exp\w*|pwn)?|exploit\w*|bof|buffer ?overflow|heap|kernel|rop)\b/],
    ["reverse", /\b(rev|re|reversing|reverse\w*|re ?eng\w*|decompil\w*|malware|crackme\w*)\b/],
    ["crypto", /\b(crypt\w*|ciphers?|encrypt\w*|rsa|aes)\b/],
    ["stego", /\b(steg\w*)\b/],
    ["forensics", /\b(foren\w*|dfir|memory|disk|incident ?response|ir|pcap|log ?analysis)\b/],
    ["osint", /\b(osint|recon\w*|geoint|socmint|open ?source ?intel\w*)\b/],
    ["mobile", /\b(mobile|android|ios|apk|ipa)\b/],
    ["hardware", /\b(hardware|hw|iot|embedded|firmware|ics|scada|rf|radio|sdr|signals?)\b/],
    ["cloud", /\b(cloud|aws|azure|gcp|kubernetes|k8s|docker|container\w*)\b/],
    ["network", /\b(net|network\w*)\b/],
    ["game", /\b(game\w*|gaming)\b/],
    ["code", /\b(ppc|programming|coding|code|scripting|algorithm\w*|algo|competitive)\b/],
    ["shell", /\b(boot ?2 ?root|pentest\w*|linux|shell|jail|pyjail|sandbox|escape|priv ?esc|red ?team\w*|ad|active ?directory|king ?of ?the ?hill|koth|attack ?defen[cs]e)\b/],
    ["misc", /\b(misc\w*|sanity|trivia|warm ?up|welcome|beginner\w*|intro\w*|other|bonus|fun)\b/],
  ];

  function wrap(body) {
    return (
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" ' +
      'stroke-linejoin="round" aria-hidden="true" focusable="false">' + body + "</svg>"
    );
  }

  function match(name) {
    var n = " " + String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() + " ";
    for (var i = 0; i < RULES.length; i++) if (RULES[i][1].test(n)) return RULES[i][0];
    return "flag";
  }

  window.CAVE_CATEGORY_ICON = function (name) {
    var key = match(name);
    return { key: key, svg: wrap(ICONS[key]) };
  };
  window.CAVE_CATEGORY_ICON.match = match;
})();
