/// <reference path="./manga-provider.d.ts" />
/// <reference path="./core.d.ts" />

/*
 * Mangago (mangago.me) manga provider for Seanime.
 *
 *   Search    /r/l_search/?name=<query>: one <li> per manga in #search_list, with
 *             its link (/read-manga/<slug>/), cover and "Other Title:" names.
 *   Chapters  /read-manga/<slug>/: the #chapter_table rows, newest first, each
 *             with a chapter link (a.chico, labels like "Vol.2 Ch.12.5 : Title"),
 *             sometimes the uploader, and the date.
 *   Pages     a chapter page carries `var imgsrcs = "<base64>"`: the page image
 *             links, comma separated, AES-128-CBC encrypted with zero padding.
 *             Key and IV are in the site's chapter.js, which is packed in the
 *             "sojson.v4" format (the source as character codes between letters)
 *             and read on every new version of that file.
 *
 * Some pages ("cspiclink" links) are stored cut into shuffled tiles that the
 * site puts back together on a canvas. An extension can only hand Seanime
 * image links, so those pages are left out and named in the log.
 *
 * Ids: a manga is its slug ("lookism"); a chapter is its path below
 * /read-manga/ with "$" for "/" ("lookism$bt$nml_chapter-637$pg-1").
 */

/** A chapter row of a manga page. */
type ChapterRow = { path: string; label: string; number: string; title: string; date: string; special: boolean };

/** Key and IV for the page lists, read from one version of chapter.js. */
type PageKey = { key: string; iv: string };

class Provider {
  base: string = "https://www.mangago.me";
  userAgent: string =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

  // Keys already read, by chapter.js URL (the URL changes with each version).
  pageKeys: { [script: string]: PageKey } = {};

  getSettings(): Settings {
    return { supportsMultiLanguage: false, supportsMultiScanlator: false };
  }

  log(message: string): void {
    console.log("[Mangago] " + message);
  }

  // ================================================================== search

  async search(options: QueryOptions): Promise<SearchResult[]> {
    const html = await this.fetchPage(`${this.base}/r/l_search/?name=${encodeURIComponent(options.query)}`);
    const list = this.between(html, 'id="search_list"', "</ul>");
    const results: SearchResult[] = [];
    for (const item of list.split(/<li\b/i).slice(1)) {
      const heading = item.match(/<h2\b[^>]*>\s*<a\b([^>]*)>([\s\S]*?)<\/a>/i);
      if (!heading) continue;
      const slug = this.mangaSlug(this.attribute(heading[1], "href"));
      if (!slug || results.some(r => r.id === slug)) continue;

      const title = this.plainText(heading[2]);
      // Seanime only rates results that list other names, so the title is one too.
      const synonyms = [title];
      const other = item.match(/Other Title:\s*<\/span>([\s\S]*?)<\/div>/i);
      if (other) {
        for (const name of this.plainText(other[1]).split(/[;,]/)) {
          const clean = name.replace(/\s+-\s*$/, "").trim();
          if (clean && synonyms.indexOf(clean) === -1) synonyms.push(clean);
        }
      }
      const cover = item.match(/<img\b([^>]*)>/i);
      const image = cover ? this.attribute(cover[1], "src") : "";
      results.push({
        id: slug,
        title,
        synonyms,
        image: image || undefined,
        imageHeaders: image ? { Referer: this.base + "/" } : undefined,
      });
    }
    this.log(`search "${options.query}": ${results.length} result(s)`);
    return results;
  }

  // ================================================================ chapters

  async findChapters(id: string): Promise<ChapterDetails[]> {
    const slug = this.mangaSlug(id) || id;
    const html = await this.fetchPage(`${this.base}/read-manga/${slug}/`);
    const rows = this.chapterRows(html, slug);
    if (rows.length === 0) {
      this.log(`no chapters on /read-manga/${slug}/`);
      return [];
    }

    // Notices and specials ("notice.", "oneshot") count only when there are
    // no numbered chapters; then they are numbered in page order.
    let chosen = rows.filter(r => !r.special);
    if (chosen.length === 0) {
      chosen = rows.slice().reverse().map((r, i) => ({ path: r.path, label: r.label, number: String(i + 1), title: r.label, date: r.date, special: false }));
    }

    // Re-uploads of a chapter ("Ch.591 : [Better Quality]"): keep the newest.
    const byNumber: { [n: string]: ChapterRow } = {};
    for (const row of chosen) {
      const kept = byNumber[row.number];
      if (!kept || row.date > kept.date) byNumber[row.number] = row;
    }
    const chapters = Object.keys(byNumber)
      .map(n => byNumber[n])
      .sort((a, b) => parseFloat(a.number) - parseFloat(b.number));

    this.log(`${slug}: ${rows.length} rows, ${chapters.length} chapters`);
    return chapters.map((row, index) => ({
      id: row.path.split("/").join("$"),
      url: `${this.base}/read-manga/${row.path}/`,
      title: row.title ? `Chapter ${row.number} - ${row.title}` : `Chapter ${row.number}`,
      chapter: row.number,
      index,
      updatedAt: row.date || undefined,
    }));
  }

  /** The chapter rows of a manga page, in page order (newest first). */
  chapterRows(html: string, slug: string): ChapterRow[] {
    const table = this.between(html, 'id="chapter_table"', "</table>");
    const rows: ChapterRow[] = [];
    for (const row of table.split(/<tr\b/i).slice(1)) {
      const link = row.match(/<a\b([^>]*\bclass\s*=\s*["'][^"']*\bchico\b[^"']*["'][^>]*)>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      const path = this.chapterPath(this.attribute(link[1], "href"), slug);
      if (!path) continue;

      const label = this.plainText(link[2]);
      const cells = row.split(/<td\b/i).slice(1);
      const date = this.isoDate(this.plainText("<td" + (cells[cells.length - 1] || "")));
      const parsed = this.parseLabel(label);
      rows.push({ path, label, number: parsed.number, title: parsed.title, date, special: parsed.number === "" });
    }
    return rows;
  }

  /**
   * A chapter label's number and title:
   *   "Ch.637" -> 637, "Ch.12.5 : Title" -> 12.5 "Title", "Vol.2 Ch.10-11 : T" -> 10 "T",
   *   "vol.tbd Ch.5" -> 5; "notice.", "oneshot", "Special. : T" -> no number.
   */
  parseLabel(label: string): { number: string; title: string } {
    const text = label.replace(/\s+/g, " ").trim();
    const m = text.match(/\bCh(?:apter)?\.?\s*(\d+(?:\.\d+)?)/i);
    const colon = text.indexOf(" : ");
    const title = colon !== -1 ? text.slice(colon + 3).trim() : "";
    if (!m) return { number: "", title: title || text };
    return { number: String(parseFloat(m[1])), title };
  }

  // =================================================================== pages

  async findChapterPages(id: string): Promise<ChapterPage[]> {
    const path = id.split("$").join("/");
    const pageUrl = `${this.base}/read-manga/${path}/`;
    const html = await this.fetchPage(pageUrl);

    const data = html.match(/\bimgsrcs\s*=\s*["']([A-Za-z0-9+/=\s]+)["']/);
    if (!data) throw new Error("Mangago: this chapter page has no page list");
    const script = html.match(/<script\b[^>]*\bsrc\s*=\s*["']([^"']*\/chapter\.js[^"']*)["']/i);
    if (!script) throw new Error("Mangago: this chapter page has no chapter.js");

    const scriptUrl = new URL(script[1], pageUrl).toString();
    const key = await this.pageKey(scriptUrl);
    const links = this.decryptList(data[1].replace(/\s+/g, ""), key)
      .split(",")
      .map(link => link.trim())
      .filter(link => /^https?:\/\//i.test(link));
    if (links.length === 0) throw new Error("Mangago: the page list could not be decrypted");

    const readable = links.filter(link => link.indexOf("cspiclink") === -1);
    if (readable.length < links.length) {
      const missing: number[] = [];
      links.forEach((link, i) => {
        if (link.indexOf("cspiclink") !== -1) missing.push(i + 1);
      });
      this.log(`${path}: pages ${missing.join(", ")} of ${links.length} are scrambled on Mangago and left out`);
    }
    if (readable.length === 0) throw new Error("Mangago: every page of this chapter is scrambled");

    this.log(`${path}: ${readable.length} page(s)`);
    return readable.map((url, index) => ({ url, index, headers: { Referer: this.base + "/" } }));
  }

  /** Key and IV from chapter.js (cached per version of the file). */
  async pageKey(scriptUrl: string): Promise<PageKey> {
    if (this.pageKeys[scriptUrl]) return this.pageKeys[scriptUrl];
    const response = await fetch(scriptUrl, { timeout: 35, headers: { Referer: this.base + "/", "User-Agent": this.userAgent } });
    if (!response.ok) throw new Error(`Mangago: chapter.js request failed (HTTP ${response.status})`);
    const source = this.unpackSojson(await response.text());

    const read = (name: string) => {
      const m = source.match(new RegExp("\\b" + name + "\\s*=\\s*CryptoJS\\.enc\\.Hex\\.parse\\(\\s*[\"']([0-9a-fA-F]+)[\"']"));
      return m ? m[1] : "";
    };
    const found = { key: read("key"), iv: read("iv") };
    if (found.key.length < 32 || found.iv.length !== 32) throw new Error("Mangago: chapter.js no longer names the page key");
    this.pageKeys = { [scriptUrl]: found };
    return found;
  }

  /** "sojson.v4" packing: the source as character codes separated by letters. Plain scripts pass through. */
  unpackSojson(script: string): string {
    const start = script.indexOf('(null,"');
    const end = script.lastIndexOf('"[');
    if (script.indexOf("sojson.v4") === -1 || start === -1 || end <= start) return script;
    return script
      .slice(start + 7, end)
      .split(/[a-zA-Z]+/)
      .filter(code => code !== "")
      .map(code => String.fromCharCode(parseInt(code, 10)))
      .join("");
  }

  /**
   * AES-CBC with zero padding. Seanime's AES.decrypt always strips PKCS#7
   * padding, which would cut the end off a list whose last block holds no
   * padding. So one more block is appended whose plaintext is a full PKCS#7
   * block (16 x 0x10): encrypting an empty message with the last cipher block
   * as IV gives exactly that block. After decryption only it is stripped, and
   * the zero padding is removed here.
   */
  decryptList(base64: string, key: PageKey): string {
    const keyBytes = CryptoJS.enc.Hex.parse(key.key);
    const cipherHex = CryptoJS.enc.Hex.stringify(CryptoJS.enc.Base64.parse(base64));
    if (cipherHex.length < 32 || cipherHex.length % 32 !== 0) return "";
    const lastBlock = CryptoJS.enc.Hex.parse(cipherHex.slice(-32));
    const extra = CryptoJS.AES.encrypt("", keyBytes, { iv: lastBlock }).toString(CryptoJS.enc.Hex).slice(0, 32);
    const sealed = CryptoJS.enc.Base64.stringify(CryptoJS.enc.Hex.parse(cipherHex + extra));
    const plain = CryptoJS.AES.decrypt(sealed, keyBytes, { iv: CryptoJS.enc.Hex.parse(key.iv) }).toString(CryptoJS.enc.Utf8);
    return plain.replace(/\u0000+$/, "");
  }

  // ================================================================ helpers

  /** A Mangago page's HTML; throws on an HTTP error or a bot check. */
  async fetchPage(url: string): Promise<string> {
    const response = await fetch(url, {
      timeout: 35,
      headers: {
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        Referer: this.base + "/",
        "User-Agent": this.userAgent,
      },
    });
    const html = await response.text();
    if (/<title>\s*Just a moment|cf-chl-|challenge-platform/i.test(html.slice(0, 5000))) {
      throw new Error("Mangago answered with a Cloudflare check instead of the page");
    }
    if (!response.ok) throw new Error(`Mangago request failed (HTTP ${response.status})`);
    return html;
  }

  /** A manga's slug from its link or id ("https://www.mangago.me/read-manga/lookism/" -> "lookism"). */
  mangaSlug(link: string): string {
    const m = String(link).match(/(?:^|\/read-manga\/)([a-z0-9_-]+)\/?$/i);
    return m ? m[1] : "";
  }

  /**
   * A chapter link's path below /read-manga/, whatever mirror domain the
   * site linked to ("lookism/bt/nml_chapter-637/pg-1"); "" for other links.
   */
  chapterPath(link: string, slug: string): string {
    const at = link.indexOf("/read-manga/" + slug + "/");
    if (at === -1) return "";
    const path = link.slice(at + "/read-manga/".length).split(/[?#]/)[0].replace(/\/+$/, "");
    return path.split("/").length >= 3 && path.indexOf("/people/") === -1 ? path : "";
  }

  /** "Dec 3, 2026" -> "2026-12-03" ("" if unreadable). */
  isoDate(text: string): string {
    const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    const m = text.match(/([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/);
    if (!m) return "";
    const month = months.indexOf(m[1].toLowerCase()) + 1;
    if (month === 0) return "";
    return `${m[3]}-${("0" + month).slice(-2)}-${("0" + m[2]).slice(-2)}`;
  }

  /** The text from the first marker to the next end marker after it ("" if the first is missing). */
  between(text: string, start: string, end: string): string {
    const at = text.indexOf(start);
    if (at === -1) return "";
    const stop = text.indexOf(end, at);
    return stop === -1 ? text.slice(at) : text.slice(at, stop);
  }

  /** An attribute's value in a tag's attribute text ("" if missing). */
  attribute(tag: string, name: string): string {
    const found = new RegExp("(?:^|[\\s<\"'])" + name + "\\s*=\\s*", "i").exec(tag);
    if (!found) return "";
    const rest = tag.slice(found.index + found[0].length);
    const quote = rest.charAt(0);
    const value = quote === '"' || quote === "'" ? rest.slice(1, rest.indexOf(quote, 1)) : rest.split(/[\s>]/)[0];
    return this.unescapeHtml(value);
  }

  /** HTML as plain text: tags dropped, entities decoded, spaces collapsed. */
  plainText(html: string): string {
    return this.unescapeHtml(String(html).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
  }

  /** HTML entities to characters. */
  unescapeHtml(text: string): string {
    const named: { [name: string]: string } = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " " };
    return String(text == null ? "" : text).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole: string, code: string) => {
      if (code.charAt(0) === "#") {
        const n = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole;
      }
      const value = named[code.toLowerCase()];
      return value !== undefined ? value : whole;
    });
  }
}
