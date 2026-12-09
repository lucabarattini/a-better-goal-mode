# A better goal mode, the skill I've always dreamed of

As an applied scientist, I've found myself multiple times in a situation where a) I need to tackle a complex problem in my pipeline; and b) I don't know what's the standard to determine it according to the literature.

Therefore, what I would typically end up doing is downloading twenty state of the art papers and prompting a frontier model to always read them first when answering me. Though, what would happen most of the time is that the model tells you it ingested the papers that you gave it, but it actually just went for a web_search_tool quick call on the internet for that paper name (I've checked it from the logs) and just read the abstract. Or, even when it did read it, it doesn't internalize how to really do things.

So, to fix this behaviour, I thought of creating a new Claude Code skill that a) lets you upload a folder X of papers that ACTUALLY want your frontier model to use; and b) generates a response by also running it against another model that acts as a critic generator. This has been scientifically demonstrated to improve the quality of the code output.

## Design

I'm a fan of n8n.io inspired architecture infographics. So, here we go with one.

![Architecture](web/media/architecture.jpg)

As you can see from the picture, the first step it takes is to explore the repo. Then it converts the PDFs to markdown files and writes a notes.md file with a section for each paper. For the PDF to MD conversion, we use Marker, as I have seen it performing well across various benchmarks.

Reading the papers and converting them to MD can be seen as a classic parallel fan-out task. Then, I've instructed the agent in the SKILL.md to ask you some clarifying questions in order to significantly improve the answer quality. Last but not least, once your answers are parsed, the draft goes to a less expensive category of models (DeepSeek V4.1 Flash or Kimi K3) that acts as a judge. The scope of it is to verify, through a model from another family, that the citations or claims being made are actually grounded in the papers.

I also tried to reduce the critic's hallucinations by passing them once more to a frontier model, which can downgrade the output when they realise those are clearly hallucinations.

You can choose how to run the skill according to your preferred setup, either on MCP, online demo or on Cloud Run.

## Concepts used

- Generator and critic (multi-agent)
- Parallel fan-out (multi-agent)
- My own MCP (coding agents)
- Human in the loop (tools and harnesses)
- Guardrails (tools and harnesses)

## Eval

In order to create an eval set which would make sense, I thought back to two of the hardest technical questions I found myself dealing with when writing my latest work. Those are, respectively, how to statistically determine if a gene is differentially expressed and, given those differentially expressed genes, what's the standard way to find their promoters.

Both of those questions have been addressed in the paper's codebase, and therefore I thought of cloning the repo twice, trimming the answers and uploading both copies to a private GCS bucket.

Then, I mainly judged the output of the frontier model manually, based on two aspects: a) does it use the concepts I ended up using (partly or completely); and b) are the citations it refers to correct.

## Token cost

Let's start from the inexpensive part: using the PDF to MD conversion API from Marker, it cost only two cents for 21 papers. What instead ended up being on another level of costs, was using a frontier model to answer the questions I gave as a sample. In this case, across multiple runs, I've spent between $2.37 and $3.28, with a run time of at least 10 minutes. I can attribute the timing to those questions being non-trivial.

## Metrics

In an ideal world, one day I'll open source this on HN (Hacker News) hoping to get some real traction. In the meantime, I would be curious to see if someone from the audience has already faced the same issue.

In a production environment, I would measure the # of papers ingested, the # of papers cited / # ingested, and then I would create a sort of NPS score and see what that looks like.

## Risks

What I was least sure of was whether the answers would actually be the right ones or not, and I was pretty impressed with them. After several iterations, the skill got significantly better. Though, across all my runs, I always measured whether or not the final answer mentions the concepts I used in the paper. Implementing it is a completely different game.

The other big risk I can foresee with this project and in general with the direction being taken by AI-labs,  is connected with safeguards being put in place. Indeed, especially Antrophic has recently introduced some serious blocks on biology-related tasks, where you would immediately be redirected to a less powerful model. Codex, though, works 100% fine for now (December 2026 - : )