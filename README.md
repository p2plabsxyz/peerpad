# peersky://p2p/peerpad/

Write code with local drafts, local LLMs, and publish over P2P

Docs: https://github.com/p2plabsxyz/peersky-browser/blob/main/docs/P2P.md

## Local AI

**Local AI** builds a new page, changes the page you have, or answers a question about it, as P2PMD's Local AI does for a note. It reads which one from the prompt, without a model:

- **A question, or an ask that only reads the code** ("how does the score work?", "explain the code") is answered under the prompt. The panes stay as they are.
- **A change** ("make the bird bigger", "I want a bikini emoji instead of a bird", "add a pause button") goes to the model with the page. It writes again only the parts it changes, and only the lines that differ go into the panes: lines it wrote the same, or spaced another way, stay as you had them, and code it left out ("// ... rest unchanged") stays too. It takes code out only when you ask for less. The panes are read only until it is in. The status says what changed ("Changed 2 places in the JavaScript."), with **Undo**.
- **A new page** is built in empty panes, when you ask for one ("make a todo app", "a new game: snake", "start over"), or when you describe a page in the starter page PeerPad opens with. It takes five steps: a name, a plan, then the HTML, the JavaScript and the CSS.
- Anything else is answered, as a question is.

- The name and the plan show in the panel as they are written, and the code comes into its pane as the model writes it. The preview catches up every moment or so.
- The pill under the prompt picks the model: **Automatic** (a model picked for each prompt) or one of your models, with every place it is ("This computer and Mac mini"), never a promise of where it runs. A mark shows the ones that read pictures. The choice is kept for PeerPad alone, and if that model is gone later, Automatic takes over and the panel says so. With another AI server set in Settings, the pill only names its model.
- While it works, the status says the step, which model writes it, and the memory it holds there, as in "Writing the CSS (5 of 5)… · Qwen3.5 9B on Studio · 7.4 GB memory in use".
- Enter sends a prompt, and Shift+Enter makes a new line in it. Prompts sent while it works are taken (Enter, or Send). Before the model has begun to write, it starts again with all of them, so one page covers them; once it writes, they run after it. Stop ends it and puts the prompts that did not run back in the box.
- Once it is done the prompt box is empty for the next one. **Undo** puts the three panes back as they were, and Cmd+Z in a pane takes back what the AI wrote there in one step. **Retry** builds the page again from the same prompt with the same model, in place of the last one. After a change, Retry asks for it again on the page as it was before it.
- A step waits as long as the model keeps writing. One that sends nothing for two minutes (five before its first words, while the model may still be loading) stops, and **Retry step N** runs it again on what the steps before it made.
- **Clear** empties the prompt with the three panes.
- A reload in the middle of the steps loses nothing: the panes are as they were before Generate (the draft keeps them that way until every step is done), the prompt is back in the box, and History lists the run as stopped at its step, with **Retry step N**, which goes on from the steps already made. A stopped run is never saved to AI memory as if it had finished.
- The panel stays open when the steps are done, with its status, Undo and Retry. The name and the plan under the prompt fold to one line ("5 steps done: ..."), which opens them again. The gear in the panel's corner opens Settings > AI / LLMs.
- **History** lists the run going now on top, marked **In progress**, with its prompt and its step; a click on it goes back to the panel. Under it are the runs that stopped and, with AI memory on, every page that finished, newest first. Opening one only shows it, its prompt and the page drawn still, as the preview shows a page Local AI wrote: the run goes on, and the panes keep what they have. **Use this** puts that page in place of the three panes, with **Undo**, and it waits while a run goes. **Back to current** closes History with the panes and the run as they are. A run that ends is listed with the rest.
- While another answer has the model, the status says "Waiting for another answer to finish…", and the step starts once it may.
- A model that gets stuck repeating itself is stopped at once: the pane it was writing goes back as it was, and the status says "Stopped: the model kept repeating itself." with **Retry step N**. Code repeats on purpose (a board of cells, a row of zeros), so in the panes only a long run of copies counts.
- A page made with AI memory on keeps the time of the newest memory it had. When newer AI memory is about it (the question in a chat shares the page's words, decided on this device with no model), the panel says so quietly, with **Update** (the page built again with the new memory) and **Dismiss** (remembered). Nothing changes until you pick Update, and nothing shows with AI memory off.

## Fetch

Fetch takes a `hyper://`, `ipfs://` or `https://` address of a page and puts its HTML, CSS and JavaScript into the panes.

## The preview

The preview runs in a sandbox with an origin of its own. Code from a fetched page or the AI runs there, but it cannot reach PeerPad, your other pages, or PeerSky's AI and memory. `localStorage` and `sessionStorage` work in it, but last only until the next redraw.

A page Local AI wrote shows still, with **Run** over the preview: no script runs in it and it loads nothing from other servers until you click Run. The model may follow words from a web page that came in with AI memory, or answer on another device, and over WebRTC a script reaches any server it names, which no rule on loading stops. After Run the preview is live as always, and so are your own edits. A reload keeps it as it was, still or run.
