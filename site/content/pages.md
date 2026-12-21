---
title: Your pages
group: Reviewing
weight: 20
lead: "Every page you are reviewing, in one list. Press P to open it."
description: "Find every page you are reviewing with fusen: search, filter by what needs you or what is shared, group by project, and remove pages."
---

Press <kbd>P</kbd>, or click the page name on the toolbar.

{{< shot name="pages" alt="Pages: a search box, All, Needs you and Shared filters, Recent or Projects, and six pages with their folders, open comments and agent status" >}}

## Find a page

- **Type** to search by title, file name or folder.
- **Needs you** shows pages with something you haven't seen, or a question the agent gave `No answer` to.
- **Shared** shows pages that have a working link.
- **Projects** groups pages by folder. fusen remembers which view you chose.

Each row shows the page's folder and file, its comments, whether it's shared, and what its agent is
doing. Click a page, or press <kbd>Enter</kbd>, to open it in a new tab.

Your pages are also on fusen's home page, [fusen.localhost:4747](http://fusen.localhost:4747).

## Remove a page

Click the bin on a page's row, or press <kbd>⌘</kbd> <kbd>⌫</kbd> (<kbd>Ctrl</kbd>
<kbd>Backspace</kbd> on Windows and Linux).

{{< shot name="pages-remove" alt="A page's row asking: Remove “Pricing page, three options”? Its comments go too. The file stays where it is. Cancel or Remove." >}}

- The page's comments and its wifi link are removed.
- Your file is not touched.
- If the page is on Cloudflare or a gist, turn that off in **Share** first.

In a terminal, `fusen list` prints your pages and their open threads. Inside an agent session it shows only that session's pages; `fusen list --all` shows every page.
