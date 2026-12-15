# Writing docs

ACS docs are written to read like careful human technical writing, such as the Kubernetes and cert-manager docs. Follow these rules when you add or change a page or a component README. [Install ACS](../getting-started/install-acs.md), [the ConfigDB README](../../acs-configdb/README.md) and [Access control](../concepts/access-control.md) are the model pages for a task page, a component README and a concept page.

## Openings

Open with what the thing is or what the reader gets done, in one sentence of about 25 words or fewer. Make the thing the subject: "ConfigDB is the Factory+ Config Store", "Install ACS on a test Kubernetes cluster with Helm".

Never describe the page. "This page explains", "This guide is for operators who" and "It is the second page of the path" are out. The folder index pages say who each section is for, and a "Next:" link does the navigation.

## Sentences

Give each sentence one fact. A typical sentence runs 12 to 18 words, and the length should vary: a 5-word step can sit next to a 30-word condition. Fewer than one sentence in ten should pass 30 words.

A sentence may carry one fact and its reason, joined by "because" or "so", when the reason is the point: "The release name must be `acs`, because several templates refer to the Traefik and InfluxDB services by that name." Split a sentence that chains a second join, or that carries two facts that are not cause and effect. Never drop a reason to make a sentence shorter.

Don't write three or more short sentences of the same shape in a row. Join two linked facts with "and", or turn a true set of parallel items into a list.

## Subjects

Name the subject. A heading never uses "it" in place of the subject: write "What the ConfigDB does" and "Run the benchmark", not "What it does" and "Run it". In prose, don't open a sentence with a bare "It", "This" or "That" when the reader would have to look back to find what it means.

Write steps as bare imperatives. Use "you" in conditions and in "you can". When you describe what happens, make the component or the command the subject: "The Edge Agent reads its config from the ConfigDB." Use the passive only when the actor doesn't matter.

Put the condition before the instruction: "If the Secret is not found, wait a minute and try again."

## Steps and reasons

Steps carry no reasons. After a command, one sentence may say what the command did or what to check. Give a reason that prevents a mistake once, before the step it protects. Put a longer explanation in a note after the step.

Add a callout only for something the reader would get wrong without it. Put a warning before a destructive command, never after it.

## Structure

- Headings are two to five words in sentence case, naming the task or the thing. Number them only in a tutorial whose steps must run in order. Don't use "Overview", "Introduction", "Summary" or "Conclusion".
- Use a list for prerequisites, options and parallel items. Use a table only for lookup, such as a setting against what it does, and keep its cells short. Don't put steps in a table.
- Bold a UI label the reader has to find, or a term where the page defines it. Don't bold the first words of list items.
- Link on the words that name the thing. Don't end paragraphs with "See X" or "For more information, see".
- Keep a "Related" list only for links the body doesn't already have.
- Stop when the task stops. Don't recap, and don't list what ACS doesn't do unless the reader would otherwise try it.

## House rules

- British spelling.
- No em dashes, en dashes or semicolons in prose.
- Never write "simple", "easy" or "just".
- Use example names only, such as `example.com`, `acs.example.com`, `ACS.EXAMPLE.COM`, `my-org` and `cell-01`, and documentation addresses such as `192.0.2.10`.
- Describe how ACS works now. Changes between versions go in the release notes, which go on each GitHub release. Put yours in the "Release notes" section of your pull request.
