import { Command } from "commander";
import { setTimeout as delay } from "node:timers/promises";
import { basename } from "node:path";
import { createPrivateExportDirectory, exportFilePath, writePrivateExport as writeFile } from "../lib/private-files.js";
import {
  selectResponseMediaDownloads,
  type CliRoundVideoDownload,
  type CliSegmentVideoDownload as ResponseSegmentDownload,
} from "../lib/response-downloads.js";
import { downloadMediaFile, mediaBudget } from "../lib/media-download.js";
import { ApiError, apiRequest } from "../lib/api-client.js";
import { printJson, printError, printSuccess, printWarning } from "../lib/output.js";
import { encodeId } from "../lib/validation.js";

interface ExportRound {
  roundNumber: number;
  questionText: string;
  transcript: string | null;
  transcriptionStatus: string;
  videoStatus: string;
  muxPlaybackId: string | null;
  muxAssetId: string | null;
  videoDurationSecs: number | null;
}

interface ExportResponseBundle {
  exportVersion: number;
  exportedAt: string;
  response: {
    _id: string;
    status: string;
    currentRound: number;
    aiSummary: string | null;
    sentimentScore: number | null;
    sentiment?: "positive" | "neutral" | "negative" | null;
    createdAt: number;
    completedAt: number | null;
  };
  contact: {
    name: string;
    email: string;
    title: string | null;
  };
  campaign: {
    _id: string;
    title: string;
    description: string | null;
    initialQuestion: string;
    maxRounds: number;
    status: string;
  };
  rounds: ExportRound[];
  media?: { version: string };
  participantVideo?: { status: string };
  insights: {
    available: boolean;
    executiveSummary: string | null;
    keyThemes: string[];
    topQuotes: string[];
    sentimentBreakdown: unknown;
    generatedAt: number | null;
    model: string | null;
  };
  manifest: {
    totalRounds: number;
    roundsWithTranscript: number;
    roundsWithVideo: number;
    hasAiSummary: boolean;
    hasSentiment: boolean;
    hasInsights: boolean;
    processingWarnings: string[];
  };
}

interface ResponseExportDownloadPayload {
  bundle: ExportResponseBundle;
  downloads: {
    bundleFileName: string;
    videos: CliRoundVideoDownload[];
    segments?: ResponseSegmentDownload[];
    participantVideo?: Omit<CliRoundVideoDownload, "roundNumber">;
    audio?: Omit<CliRoundVideoDownload, "roundNumber">;
    additionalParticipantVideos?: Omit<CliRoundVideoDownload, "roundNumber">[];
  };
}

interface MediaExportOutcome {
  roundNumber?: number;
  segmentId?: string;
  sequence?: number;
  kind?: "participant_video" | "interview_audio";
  fileName: string;
  status: "downloaded" | "preparing" | "unavailable" | "failed";
  reason: string | null;
}

interface ResponseExportOutcome {
  responseId: string;
  status: "exported" | "partial" | "failed";
  directory?: string;
  warnings: string[];
}

interface CampaignExportPayload {
  campaign: {
    _id: string;
    title: string;
    description: string | null;
    status: string;
  };
  totalResponses: number;
  responses: ExportResponseBundle[];
  isDone?: boolean;
  continueCursor?: string | null;
}

async function campaignExport(campaignId: string, includeTest: boolean) {
  let combined: CampaignExportPayload | null = null;
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    const result = await apiRequest<CampaignExportPayload>("GET", `/campaigns/${encodeId(campaignId)}/export`, undefined, {
      pageSize: "1", ...(includeTest ? { includeTest: "true" } : {}), ...(cursor ? { cursor } : {}),
    });
    if (!result.data) return { ...result, data: null };
    if (!combined) combined = { ...result.data, responses: [], totalResponses: 0 };
    combined.responses.push(...result.data.responses);
    combined.totalResponses += result.data.responses.length;
    if (result.data.isDone !== false) return { ...result, data: combined };
    const next = result.data.continueCursor;
    if (typeof next !== "string" || !next || seen.has(next)) throw new Error("Campaign export returned an invalid continuation cursor");
    seen.add(next);
    cursor = next;
  } while (cursor);
  throw new Error("Campaign export did not complete");
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

const CAMERA_POLL_INTERVAL_MS = 5_000;
const CAMERA_WAIT_LIMIT_MS = 60_000;

async function responseExport(campaignId: string, responseId: string) {
  const path = `/campaigns/${encodeId(campaignId)}/responses/${encodeId(responseId)}/export`;
  const load = async (signal?: AbortSignal) => {
    const result = await apiRequest<ResponseExportDownloadPayload>("GET", path, undefined, undefined, { signal });
    if (!result.data) throw new Error("Failed to load downloadable assets");
    return result.data;
  };
  let payload = await load();
  const cameraPreparing = () => payload.downloads.participantVideo?.status === "preparing" ||
    payload.downloads.additionalParticipantVideos?.some(part => part.status === "preparing");
  if (!cameraPreparing()) return payload;
  printWarning(`Waiting up to one minute for the participant video MP4 for response ${responseId}.`);
  const deadline = AbortSignal.timeout(CAMERA_WAIT_LIMIT_MS);
  for (let waited = 0; waited < CAMERA_WAIT_LIMIT_MS && cameraPreparing(); waited += CAMERA_POLL_INTERVAL_MS) {
    try {
      await delay(CAMERA_POLL_INTERVAL_MS, undefined, { signal: deadline });
      payload = await load(deadline);
    } catch (error) {
      if (deadline.aborted) break;
      // Keep the last successful export through a transient read failure. Losing access ends the operation.
      if (!(error instanceof TypeError || error instanceof ApiError && (error.status === 429 || error.status >= 500))) throw error;
    }
  }
  return payload;
}

async function writeResponseBundle(
  outputDir: string,
  payload: ResponseExportDownloadPayload,
  budget: ReturnType<typeof mediaBudget>,
): Promise<{ dir: string; warnings: string[]; failedDownloads: number; pendingCameraDownloads: number }> {
  const { bundle, downloads } = payload;
  const contactSlug = slugify(bundle.contact.name || "unknown");
  const dateSlug = new Date(bundle.response.createdAt)
    .toISOString()
    .slice(0, 10);
  const responseIdSuffix = slugify(bundle.response._id.split(":").pop() ?? bundle.response._id).slice(0, 64);
  const responseDir = createPrivateExportDirectory(outputDir,
    `response-${contactSlug.slice(0, 64)}-${dateSlug}-${responseIdSuffix}`);

  // Write the full bundle JSON
  await writeFile(
    exportFilePath(responseDir, "response.json"),
    JSON.stringify(bundle, null, 2),
  );

  // Write per-round transcripts as individual text files
  for (const round of bundle.rounds) {
    if (round.transcript) {
      await writeFile(
        exportFilePath(responseDir, `round-${round.roundNumber}-transcript.txt`),
        `Question: ${round.questionText}\n\n${round.transcript}`,
      );
    }
  }

  // Write AI summary if available
  if (bundle.response.aiSummary) {
    await writeFile(
      exportFilePath(responseDir, "ai-summary.txt"),
      bundle.response.aiSummary,
    );
  }

  // Write insights if available
  if (bundle.insights.available) {
    await writeFile(
      exportFilePath(responseDir, "insights.json"),
      JSON.stringify(bundle.insights, null, 2),
    );
  }

  const warnings = [...bundle.manifest.processingWarnings];
  const videoDownloads: MediaExportOutcome[] = [];
  const audioDownloads: MediaExportOutcome[] = [];
  let failedDownloads = 0;
  let pendingCameraDownloads = 0;
  for (const media of selectResponseMediaDownloads(bundle.media?.version, downloads)) {
    let outcome: MediaExportOutcome["status"];
    let reason: string | null = null;
    if (media.status !== "ready" || !media.url) {
      outcome = media.status === "ready" ? "failed" : media.status;
      reason = media.reason ?? (media.status === "ready" ? "Ready media has no download URL" : "Media download unavailable");
      if ("kind" in media && media.kind === "participant_video") {
        if (outcome === "preparing") pendingCameraDownloads++;
        else if (outcome === "unavailable" && bundle.participantVideo?.status === "ready") failedDownloads++;
      }
    } else {
      try {
        if (media.fileName.toLowerCase() === "manifest.json") {
          throw new Error("Media file name conflicts with manifest.json");
        }
        await downloadMediaFile(exportFilePath(responseDir, media.fileName), media.url, budget);
        outcome = "downloaded";
      } catch (error) {
        outcome = "failed";
        reason = error instanceof Error ? error.message : "media download failed";
      }
    }
    if (outcome === "failed") failedDownloads++;
    if (reason) warnings.push(`${media.label}: ${reason}`);
    const identity = "roundNumber" in media ? { roundNumber: media.roundNumber }
      : "segmentId" in media ? { segmentId: media.segmentId, sequence: media.sequence }
      : { kind: media.kind };
    const outcomes = "kind" in media && media.kind === "interview_audio" ? audioDownloads : videoDownloads;
    outcomes.push({ ...identity, fileName: media.fileName, status: outcome, reason });
  }

  const finalWarnings = [...new Set(warnings)];
  await writeFile(
    exportFilePath(responseDir, "manifest.json"),
    JSON.stringify({ ...bundle.manifest, processingWarnings: finalWarnings, videoDownloads, audioDownloads }, null, 2),
  );

  return { dir: responseDir, warnings: finalWarnings, failedDownloads, pendingCameraDownloads };
}

export function createResponsesCommand(): Command {
  const responses = new Command("responses").description(
    "Download and export survey responses",
  );

  responses
    .command("download")
    .description("Download response exports for a campaign")
    .requiredOption("--campaign-id <id>", "Campaign ID")
    .option("--response-id <id>", "Single response ID (omit for all)")
    .option(
      "--output-dir <dir>",
      "Output directory",
      "./pointed-export",
    )
    .option(
      "--include-test",
      "Include responses from test survey invites",
      false,
    )
    .action(
      async (options: {
        campaignId: string;
        responseId?: string;
        outputDir: string;
        includeTest: boolean;
      }) => {
        try {
          const budget = mediaBudget();
          if (options.responseId !== undefined) {
            const payload = await responseExport(options.campaignId, options.responseId);
            const { dir, warnings, failedDownloads, pendingCameraDownloads } = await writeResponseBundle(options.outputDir, payload, budget);
            if (pendingCameraDownloads) {
              printError(`Response export is incomplete. The participant video MP4 is still preparing. Run the same download command again. Saved files to ${dir}`);
              process.exitCode = 1;
            } else if (failedDownloads > 0) {
              printError(`Response export is incomplete: ${failedDownloads} media download(s) failed. Saved files to ${dir}`);
              process.exitCode = 1;
            } else {
              printSuccess(`Exported response to ${dir}`);
            }
            if (warnings.length > 0) {
              printWarning(
                `Warnings:\n${warnings.map((w) => `  - ${w}`).join("\n")}`,
              );
            }
          } else {
            // Full campaign export
            const res = await campaignExport(options.campaignId, options.includeTest);
            if (!res.data) {
              printError("Campaign not found");
              process.exit(1);
            }
            const campaignSlug = slugify(
              res.data.campaign.title || "campaign",
            );
            const campaignDir = createPrivateExportDirectory(options.outputDir,
              `campaign-${campaignSlug.slice(0, 64)}`);

            // Write campaign-level metadata
            await writeFile(
              exportFilePath(campaignDir, "campaign.json"),
              JSON.stringify(res.data.campaign, null, 2),
            );

            let totalWarnings = 0;
            let exportedResponses = 0;
            const outcomes: ResponseExportOutcome[] = [];
            for (const bundle of res.data.responses) {
              try {
                const payload = await responseExport(options.campaignId, bundle.response._id);
                const { dir, warnings, failedDownloads, pendingCameraDownloads } = await writeResponseBundle(campaignDir, payload, budget);
                if (pendingCameraDownloads) {
                  const message = `Participant video MP4 still preparing. Retry with pointed responses download --campaign-id ${options.campaignId} --response-id ${bundle.response._id}.`;
                  warnings.push(message);
                  printWarning(message);
                }
                totalWarnings += warnings.length;
                const complete = failedDownloads + pendingCameraDownloads === 0;
                if (complete) exportedResponses += 1;
                outcomes.push({
                  responseId: bundle.response._id,
                  status: complete ? "exported" : "partial",
                  directory: basename(dir),
                  warnings,
                });
              } catch (error) {
                const reason = error instanceof Error ? error.message : "request failed";
                totalWarnings += 1;
                outcomes.push({ responseId: bundle.response._id, status: "failed", warnings: [reason] });
                printWarning(
                  `Warning: failed to export response ${bundle.response._id}: ${reason}`,
                );
              }
            }

            const failedResponses = outcomes.filter(outcome => outcome.status !== "exported").length;
            await writeFile(
              exportFilePath(campaignDir, "manifest.json"),
              JSON.stringify({ totalResponses: res.data.totalResponses, exportedResponses, failedResponses, responses: outcomes }, null, 2),
            );
            const summary = `Exported ${exportedResponses} of ${res.data.totalResponses} response(s) to ${campaignDir}`;
            if (failedResponses > 0) {
              printError(`${summary}. ${failedResponses} response export(s) incomplete; completed files were preserved.`);
              process.exitCode = 1;
            } else {
              printSuccess(summary);
            }
            if (totalWarnings > 0) {
              printWarning(
                `${totalWarnings} processing warning(s) across responses. Check campaign and individual manifest.json files for details.`,
              );
            }
          }
        } catch (error) {
          printError(
            error instanceof Error ? error.message : "Request failed",
          );
          process.exit(1);
        }
      },
    );

  responses
    .command("list")
    .description("List responses for a campaign (metadata only)")
    .requiredOption("--campaign-id <id>", "Campaign ID")
    .option(
      "--include-test",
      "Include responses from test survey invites",
      false,
    )
    .action(async (options: { campaignId: string; includeTest: boolean }) => {
      try {
        const res = await campaignExport(options.campaignId, options.includeTest);
        if (!res.data) {
          printError("Campaign not found");
          process.exit(1);
        }
        const summary = res.data.responses.map((bundle) => ({
          responseId: bundle.response._id,
          contact: bundle.contact.name,
          status: bundle.response.status,
          rounds: bundle.manifest.totalRounds,
          ...(bundle.participantVideo ? { participantVideo: bundle.participantVideo.status } : {}),
          hasAiSummary: bundle.manifest.hasAiSummary,
          hasSentiment: bundle.manifest.hasSentiment,
          warnings: bundle.manifest.processingWarnings.length,
        }));
        printJson(summary);
      } catch (error) {
        printError(
          error instanceof Error ? error.message : "Request failed",
        );
        process.exit(1);
      }
    });

  return responses;
}
