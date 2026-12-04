import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { LazyMotion, domAnimation, m } from "framer-motion";
import {
  Github,
  ExternalLink,
  Star,
  MessageCircle,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { modalKeyFromHash, useHashModalOpen } from "../hooks/useModalHistory";
import cardsData from "../data/cardsdata.json";
import {
  subscribeOssContributions,
  retryOssContributions,
  type Contribution,
} from "../utils/ossContributionsClient";
import LoadError from "./LoadError";
import { startLlmRepoStarsPolling } from "../utils/llmRepoStarsClient";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import reactjs from "../data/React.svg";
import nextjs from "../data/Next.js.svg";
import nodejs from "../data/Node.js.svg";
import fastapi from "../data/FastAPI.svg";
import redux from "../data/Redux.svg";
import expressjs from "../data/Express.svg";
import mongodb from "../data/MongoDB.svg";
import postgresql from "../data/PostgresSQL.svg";
import motionIcon from "../data/Brand-Framer-Motion--Streamline-Tabler.svg";
import chartjs from "../data/Chartjs.svg";
import typescript from "../data/TypeScript.svg";
import tailwindcss from "../data/Tailwind CSS.svg";
import langchain from "../data/LangChain.svg";
import huggingface from "../data/huggingface-color.svg";
import chromadb from "../data/chroma.svg";
import pytorch from "../data/PyTorch.svg";
import python from "../data/python.svg";
import pandas from "../data/Pandas.svg";
import matplotlib from "../data/Matplotlib.svg";
import langgraph from "../data/langgraph.svg";
import sqlite from "../data/SQLite.svg";
import docker from "../data/Docker.svg";
import webApprovalImg from "../data/web_approval.webp";
import classificationLossImg from "../data/classification_loss.webp";
import instructionLossImg from "../data/instruction_finetuning_loss.webp";
import vocalopsArchSvg from "../assets/diagrams/vocalops-architecture.svg?raw";
import vocalopsWritesSvg from "../assets/diagrams/vocalops-writes.svg?raw";
import productwizzArchSvg from "../assets/diagrams/productwizz-architecture.svg?raw";
import productwizzAnswerSvg from "../assets/diagrams/productwizz-answering.svg?raw";
import llmArchSvg from "../assets/diagrams/llm-architecture.svg?raw";
import llmFinetuneSvg from "../assets/diagrams/llm-finetuning.svg?raw";
import ProjectCardContent from "./ProjectCardContent";
import BentoGrid from "./bento/BentoGrid";
import BentoCard from "./bento/BentoCard";
import BentoModal from "./bento/Modal";
import { Placeholder } from "./Placeholder";
import { rememberUiState, restoredUiState, takeRestoredModal } from "../utils/restoredPageState";

const techstackIcons: Record<string, any> = {
  ReactJS: reactjs,
  NextJS: nextjs,
  NodeJS: nodejs,
  FastAPI: fastapi,
  Redux: redux,
  ExpressJS: expressjs,
  MongoDB: mongodb,
  PostgreSQL: postgresql,
  Motion: motionIcon,
  ChartJS: chartjs,
  TypeScript: typescript,
  TailwindCSS: tailwindcss,
  Langchain: langchain,
  HuggingFace: huggingface,
  ChromaDB: chromadb,
  PyTorch: pytorch,
  Python: python,
  Pandas: pandas,
  Matplotlib: matplotlib,
  LangGraph: langgraph,
  SQLite: sqlite,
  Docker: docker,
};

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const content_cache = new Map<string, string>();

function mermaidFigure(svg: string, label: string) {
  const cleaned = svg
    .replace(/^\uFEFF/, "")
    .replace(/^<\?xml[^>]*>\s*/i, "")
    .replace(/<svg\b/, '<svg focusable="false" aria-hidden="true"');
  const width = Number(cleaned.match(/viewBox="([\d.\s-]+)"/)?.[1]?.trim().split(/\s+/)[2]);
  const widthStyle = Number.isFinite(width) && width > 0 ? `--diagram-width: ${width}px` : "";
  const safeLabel = label.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return `<figure class="post-mermaid"><div class="post-mermaid-scroll" tabindex="0"><div class="post-mermaid-canvas" style="${widthStyle}" role="img" aria-label="${safeLabel}">${cleaned}</div></div><p class="post-mermaid-hint">Scroll sideways to see the full diagram</p></figure>`;
}

const DIAGRAMS: Record<string, string> = {
  "{{VOCALOPS_ARCH_DIAGRAM}}": mermaidFigure(
    vocalopsArchSvg,
    "VocalOps architecture. Voice or text is transcribed, then a router LLM chooses read tools or write tools that only propose a change. A commit happens after approval. History and checkpoints stay in a sidecar folder.",
  ),
  "{{VOCALOPS_WRITE_DIAGRAM}}": mermaidFigure(
    vocalopsWritesSvg,
    "VocalOps write flow. A request is validated and previewed. If it is not approved, nothing changes. If it is approved, the schema and rows are checked under a lock, the old rows are saved, and the write commits only when the rows still match the preview.",
  ),
  "{{PRODUCTWIZZ_ARCH_DIAGRAM}}": mermaidFigure(
    productwizzArchSvg,
    "ProductWizz architecture. A Chrome side panel talks to a service worker, which runs content scripts and stores job state. The worker sends product data to a local server that embeds reviews, retrieves them, and streams a Zephyr answer with sources back to the panel.",
  ),
  "{{PRODUCTWIZZ_ANSWER_DIAGRAM}}": mermaidFigure(
    productwizzAnswerSvg,
    "How ProductWizz answers a question. Aggregate questions use map-reduce across all reviews. Other questions are filtered, retrieved, reranked, and streamed with citations.",
  ),
  "{{LLM_ARCH_DIAGRAM}}": mermaidFigure(
    llmArchSvg,
    "GPT architecture. Input text is tokenized, embedded with token and position embeddings, passed through 12 transformer blocks of causal multi-head attention and a feed-forward network, then a final LayerNorm and output head produce next-token logits.",
  ),
  "{{LLM_FINETUNE_DIAGRAM}}": mermaidFigure(
    llmFinetuneSvg,
    "Two fine-tuning paths from pretrained GPT-2 weights. Classification replaces the output head and trains the last block for spam detection. Instruction tuning formats Alpaca prompts, masks padding in the loss, and generates a response.",
  ),
};

const getProcessedContent = (content: string) => {
  if (content_cache.has(content)) {
    return content_cache.get(content) || content;
  }
  const processed = Object.entries(DIAGRAMS).reduce(
    (html, [token, figure]) => html.replaceAll(token, figure),
    content,
  ).replace(
    "{{VOCALOPS_APPROVAL_IMAGE}}",
    `<figure class="post-figure-shot my-6" style="--shot-width: 720px"><span class="media-skel media-skel-framed block rounded-lg" style="aspect-ratio:${webApprovalImg.width}/${webApprovalImg.height}"><img src="${webApprovalImg.src}" alt="VocalOps showing a query result and an update waiting for approval" width="${webApprovalImg.width}" height="${webApprovalImg.height}" class="w-full h-auto rounded-lg" /></span><figcaption>A query result, and the update waiting for approval.</figcaption></figure>`,
  ).replace(
    "{{CLASSIFICATION_LOSS_IMAGE}}",
    `<figure class="post-figure-shot my-6" style="--shot-width: ${classificationLossImg.width}px"><span class="media-skel media-skel-framed block rounded-lg" style="aspect-ratio:${classificationLossImg.width}/${classificationLossImg.height}"><img src="${classificationLossImg.src}" alt="Training and validation loss for the spam classifier over five epochs" width="${classificationLossImg.width}" height="${classificationLossImg.height}" class="w-full h-auto rounded-lg" /></span><figcaption>Training and validation loss for the spam classifier.</figcaption></figure>`,
  ).replace(
    "{{INSTRUCTION_FINETUNING_LOSS_IMAGE}}",
    `<figure class="post-figure-shot my-6" style="--shot-width: ${instructionLossImg.width}px"><span class="media-skel media-skel-framed block rounded-lg" style="aspect-ratio:${instructionLossImg.width}/${instructionLossImg.height}"><img src="${instructionLossImg.src}" alt="Training and validation loss for instruction tuning over two epochs" width="${instructionLossImg.width}" height="${instructionLossImg.height}" class="w-full h-auto rounded-lg" /></span><figcaption>Training and validation loss for instruction tuning.</figcaption></figure>`,
  );
  content_cache.set(content, processed);
  return processed;
};

function TechStack({ techstack }: { techstack?: string[] }) {
  const [hovered, setHovered] = useState<{ tech: string; x: number; y: number } | null>(null);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const showTooltip = useCallback((e: React.SyntheticEvent<HTMLDivElement>, tech: string) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setHovered({ tech, x: rect.left + rect.width / 2, y: rect.bottom });
  }, []);
  const hideTooltip = useCallback(() => setHovered(null), []);

  return (
    <div className="flex flex-wrap gap-2 w-full">
      {techstack?.map((tech, i) => {
        const icon = techstackIcons[tech];
        return (
          <div
            key={i}
            role="img"
            tabIndex={0}
            onMouseEnter={(e) => showTooltip(e, tech)}
            onMouseLeave={hideTooltip}
            onFocus={(e) => showTooltip(e, tech)}
            onBlur={hideTooltip}
            aria-label={tech}
            className="flex size-8 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-[var(--border-subtle)] bg-[var(--surface-raised)] p-1 relative hover:border-[var(--accent)] transition-colors"
          >
            {icon && (
              <img
                src={icon.src}
                width={32}
                height={32}
                alt=""
                className="size-full object-contain"
                loading="lazy"
                decoding="async"
              />
            )}
          </div>
        );
      })}
      {mounted &&
        hovered &&
        createPortal(
          <div
            className="pointer-events-none fixed z-[10000] -translate-x-1/2 translate-y-2 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-raised)] px-2.5 py-1 type-caption text-[var(--text-primary)] shadow-lg whitespace-nowrap"
            style={{ left: hovered.x, top: hovered.y }}
          >
            {hovered.tech}
          </div>,
          document.body,
        )}
    </div>
  );
}

const OSS_MODAL_ID = "oss-contributions";
const LLM_FROM_SCRATCH_ID = "project-llm-from-scratch";
const OSS_HISTORY_KEY = "open-source";
const SWIPE_MIN_PX = 60;

function formatContributionDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function OssShimmerBar({
  width,
  tone = "body",
}: {
  width?: number;
  tone?: "body" | "caption";
}) {
  return (
    <Placeholder
      className={
        tone === "caption"
          ? "h-[1lh] max-w-full rounded-md type-caption"
          : "h-[1lh] max-w-full rounded-md type-body-sm"
      }
      style={width ? { width } : { width: "100%" }}
    />
  );
}

const ProjectsBentoGrid: React.FC = () => {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [originId, setOriginId] = useState<string | null>(null);
  const [navDirection, setNavDirection] = useState(0);
  const [activeCategory, setActiveCategory] = useState<"web" | "aiml">("aiml");
  const [restoredScroll, setRestoredScroll] = useState(0);

  useEffect(() => {
    if (restoredUiState("projectsCategory") === "web") setActiveCategory("web");
    const restored = takeRestoredModal(
      (modal) =>
        modal === `card-${OSS_MODAL_ID}` ||
        cardsData.some((card) => card.type === "project" && `card-${card.id}` === modal),
    );
    const hashKey = restored?.modal ? null : modalKeyFromHash();
    const id = restored?.modal
      ? restored.modal.slice("card-".length)
      : hashKey === OSS_HISTORY_KEY
        ? OSS_MODAL_ID
        : cardsData.some((card) => card.type === "project" && card.id === hashKey)
          ? hashKey
          : null;
    if (!id) return;
    const card = cardsData.find((item) => item.id === id);
    if (card?.category === "web" || card?.category === "aiml") setActiveCategory(card.category);
    setRestoredScroll(restored?.modalScroll ?? 0);
    setOriginId(id);
    setSelectedId(id);
  }, []);

  const openCard = useCallback((id: string) => {
    setNavDirection(0);
    setOriginId(id);
    setSelectedId(id);
  }, []);

  useHashModalOpen((key) => {
    const id =
      key === OSS_HISTORY_KEY
        ? OSS_MODAL_ID
        : cardsData.find((card) => card.type === "project" && card.id === key)?.id;
    if (!id) return;
    const card = cardsData.find((item) => item.id === id);
    if (card?.category === "web" || card?.category === "aiml") setActiveCategory(card.category);
    openCard(id);
  });

  const selectCategory = useCallback((category: "web" | "aiml") => {
    setActiveCategory(category);
    rememberUiState("projectsCategory", category);
  }, []);
  const wrapperRef = useRef<HTMLDivElement>(null);

  const [contributions, setContributions] = useState<Contribution[] | null>(
    null,
  );
  const [ossError, setOssError] = useState(false);
  const [llmStars, setLlmStars] = useState<number | null>(null);
  const [llmStarsFailed, setLlmStarsFailed] = useState(false);

  useEffect(() => {
    return subscribeOssContributions((snap) => {
      if (snap.data) {
        setContributions(snap.data);
        setOssError(false);
      } else if (snap.error && !snap.loading) {
        setOssError(true);
      } else if (snap.loading) {
        setOssError(false);
      }
    });
  }, []);

  useEffect(() => {
    return startLlmRepoStarsPolling(setLlmStars, setLlmStarsFailed);
  }, []);

  const orgLogos = useMemo(() => {
    if (!contributions) return [];
    const seen = new Set<string>();
    const logos: string[] = [];
    for (const c of contributions) {
      const org = c.repoName.split("/")[0];
      if (seen.has(org)) continue;
      seen.add(org);
      logos.push(c.orgLogo);
    }
    return logos;
  }, [contributions]);

  const orgCount = orgLogos.length;

  const selectedItem: any = useMemo(
    () => cardsData.find((item) => item.id === selectedId),
    [selectedId],
  );

  const projects: any[] = useMemo(
    () =>
      cardsData.filter(
        (item) => item.type === "project" && item.category === activeCategory,
      ),
    [activeCategory],
  );

  const handleClose = useCallback(() => {
    setSelectedId(null);
    setOriginId(null);
    setRestoredScroll(0);
  }, []);

  const projectIndex = projects.findIndex((p) => p.id === selectedId);
  const canNavigate = projectIndex !== -1 && projects.length > 1;
  const prevProject = canNavigate
    ? projects[(projectIndex - 1 + projects.length) % projects.length]
    : null;
  const nextProject = canNavigate ? projects[(projectIndex + 1) % projects.length] : null;

  const goToProject = useCallback(
    (step: 1 | -1) => {
      const target = step === 1 ? nextProject : prevProject;
      if (!target) return;
      setNavDirection(step);
      setSelectedId(target.id);
      setRestoredScroll(0);
      if (wrapperRef.current) wrapperRef.current.scrollTop = 0;
    },
    [nextProject, prevProject],
  );

  useEffect(() => {
    if (!canNavigate) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      e.preventDefault();
      goToProject(e.key === "ArrowRight" ? 1 : -1);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [canNavigate, goToProject]);

  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    const t = e.touches[0];
    touchStartRef.current = e.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null;
  }, []);
  const handleTouchEnd = useCallback(
    (e: React.TouchEvent) => {
      const start = touchStartRef.current;
      touchStartRef.current = null;
      if (!start || !canNavigate) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dy) > Math.abs(dx) * 0.6) return;
      goToProject(dx < 0 ? 1 : -1);
    },
    [canNavigate, goToProject],
  );

  return (
    <LazyMotion features={domAnimation}>
      <div className="w-full max-w-[1400px] mx-auto px-4">
        <div className="flex flex-wrap justify-between items-end gap-4 mb-8">
          <h2 id="projects-heading" className="text-[var(--text-primary)]">
            Projects
          </h2>
          <div
            className="flex gap-1 border-b border-[var(--border-subtle)]"
            role="tablist"
            aria-label="Project categories"
          >
            {(["aiml", "web"] as const).map((cat) => (
              <button
                key={cat}
                onClick={() => selectCategory(cat)}
                role="tab"
                aria-selected={activeCategory === cat}
                id={`tab-${cat}`}
                aria-controls="projects-panel"
                className={cn(
                  "px-4 py-2 cursor-pointer type-ui font-bold transition-colors border-b-2 -mb-px",
                  activeCategory === cat
                    ? "border-[var(--accent)] text-[var(--text-primary)]"
                    : "border-transparent text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]",
                )}
              >
                {cat === "aiml" ? "AI/ML" : "Web"}
              </button>
            ))}
          </div>
        </div>

        <BentoGrid id="projects-panel" role="tabpanel" aria-labelledby={`tab-${activeCategory}`}>
          {projects.map((project) => (
            <BentoCard
              key={project.id}
              span="third"
              expandable
              onActivate={() => openCard(project.id)}
              selected={originId === project.id}
              layoutId={`card-${project.id}`}
              aria-label={`${project.data.name} - view case study`}
            >
              <div className="project-card">
                <div className="project-card__main">
                  <h3 className="mb-2 pr-8 font-bold">{project.data.name}</h3>
                  <p
                    className="type-body-sm text-[var(--text-secondary)]"
                    dangerouslySetInnerHTML={{ __html: project.data.summary }}
                  />
                </div>
                <div className="project-card__foot">
                  <TechStack techstack={project.data.techstack} />
                  <div className="project-card-footer">
                    <div className="project-card-footer__links">
                      {project.data.live && (
                        <a
                          href={project.data.live}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="project-card-action project-card-action--link"
                          aria-label={`Live demo: ${project.data.name}`}
                        >
                          <span className="project-card-action__icon" aria-hidden="true">
                            <ExternalLink size={14} />
                          </span>
                          Live
                        </a>
                      )}
                      {project.data.github && (
                        <span className="project-card-footer__github">
                          <a
                            href={project.data.github}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="project-card-action project-card-action--link"
                            aria-label={`GitHub repository: ${project.data.name}`}
                          >
                            <span className="project-card-action__icon" aria-hidden="true">
                              <Github size={14} />
                            </span>
                            GitHub
                          </a>
                          {project.id === LLM_FROM_SCRATCH_ID &&
                            (llmStars !== null ? (
                              <span className="project-card-action project-card-action--meta tabular-nums">
                                <span className="project-card-action__icon" aria-hidden="true">
                                  <Star size={14} />
                                </span>
                                {llmStars.toLocaleString()}
                                <span className="sr-only"> GitHub stars</span>
                              </span>
                            ) : llmStarsFailed ? null : (
                              <span
                                className="project-card-action project-card-action--meta"
                                aria-hidden="true"
                              >
                                <span className="project-card-action__icon">
                                  <Star size={14} />
                                </span>
                                <Placeholder className="h-[1lh] w-[4ch] rounded-sm" />
                              </span>
                            ))}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </BentoCard>
          ))}

          <BentoCard
            span="wide"
            expandable
            onActivate={() => openCard(OSS_MODAL_ID)}
            selected={originId === OSS_MODAL_ID}
            layoutId={`card-${OSS_MODAL_ID}`}
            aria-label="Open Source Contributions - view all"
          >
            <div className="flex h-full flex-col gap-6">
              <div className="min-w-0 space-y-2">
                  <h3 className="font-bold">Open Source</h3>
                  <p className="type-body-sm text-[var(--text-secondary)]">
                    Merged PRs and issues on organization-owned repos.
                  </p>
                  {!contributions && !ossError ? (
                    <Placeholder className="h-[1lh] w-[22ch] max-w-full type-body-sm rounded-md" />
                  ) : ossError ? (
                    <LoadError
                      what="contributions"
                      onRetry={retryOssContributions}
                      className="items-start text-left"
                    />
                  ) : contributions?.length === 0 ? (
                    <p className="type-body-sm text-[var(--text-tertiary)] italic">
                      No contributions yet - check back soon.
                    </p>
                  ) : (
                    <p className="type-body-sm text-[var(--text-secondary)]">
                      {contributions!.length} contribution
                      {contributions!.length === 1 ? "" : "s"} · {orgCount} org
                      {orgCount === 1 ? "" : "s"}
                    </p>
                  )}
                </div>

              {!contributions && !ossError ? (
                <div className="grid min-w-0 flex-1 grid-cols-1 gap-4 sm:grid-cols-2">
                  {[0, 1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className="flex min-w-0 items-start gap-3 rounded-[var(--radius-control)] bg-[var(--surface-raised)]/40 p-3"
                    >
                      <Placeholder className="size-8 shrink-0 rounded-full" />
                      <div className="min-w-0 flex-1 space-y-1">
                        <OssShimmerBar />
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <OssShimmerBar width={96} tone="caption" />
                          <OssShimmerBar width={40} tone="caption" />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}

              {contributions && contributions.length > 0 ? (
                <div className="grid min-w-0 flex-1 grid-cols-1 gap-4 sm:grid-cols-2">
                  {contributions.slice(0, 4).map((c) => (
                    <div
                      key={c.id}
                      className="flex min-w-0 items-start gap-3 rounded-[var(--radius-control)] bg-[var(--surface-raised)]/40 p-3"
                    >
                      <img
                        src={c.orgLogo}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className="size-8 shrink-0 rounded-full object-cover bg-[var(--surface-raised)]"
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="type-body-sm font-bold truncate text-[var(--text-primary)]">
                          {c.title}
                        </p>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 type-caption text-[var(--text-tertiary)]">
                          <span className="truncate">{c.repoName}</span>
                          <span className="flex shrink-0 items-center gap-1">
                            <Star size={11} aria-hidden="true" />
                            {c.repoStars.toLocaleString()}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </BentoCard>
        </BentoGrid>

        <BentoModal
          open={
            (!!selectedId && !!selectedItem) || selectedId === OSS_MODAL_ID
          }
          onClose={handleClose}
          layoutId={originId ? `card-${originId}` : undefined}
          stateId={selectedId ? `card-${selectedId}` : undefined}
          historyKey={
            selectedId === OSS_MODAL_ID ? OSS_HISTORY_KEY : (selectedId ?? undefined)
          }
          titleId="project-modal-title"
          closeLabel={
            selectedId === OSS_MODAL_ID
              ? "Close open source contributions"
              : "Close project details"
          }
          contentRef={wrapperRef}
          initialScrollTop={restoredScroll}
          headerActions={
            selectedItem ? (
              <>
                {selectedItem.data.live && (
                  <a
                    href={selectedItem.data.live}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="project-link-icon"
                    aria-label={`View live demo of ${selectedItem.data.name}`}
                    title="View Live Demo"
                  >
                    <ExternalLink size={20} aria-hidden="true" />
                  </a>
                )}
                {selectedItem.data.github && (
                  <a
                    href={selectedItem.data.github}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="project-link-icon"
                    aria-label={`View source code of ${selectedItem.data.name} on GitHub`}
                    title="View on GitHub"
                  >
                    <Github size={20} aria-hidden="true" />
                  </a>
                )}
              </>
            ) : undefined
          }
        >
          {selectedId === OSS_MODAL_ID ? (
            <div className="flex flex-col gap-6">
              <div className="pr-24">
                <h2 id="project-modal-title">Open Source Contributions</h2>
                <p className="type-body-sm text-[var(--text-tertiary)] mt-1">
                  Merged pull requests and issues on organization-owned repos.
                </p>
              </div>
              <div className="flex flex-col gap-3">
                {!contributions && !ossError
                  ? [0, 1, 2, 3].map((i) => (
                      <div
                        key={i}
                        className="group/row flex items-center gap-3 p-3 rounded-[var(--radius-control)] border border-[var(--border-subtle)]"
                      >
                        <Placeholder className="size-8 shrink-0 rounded-full" />
                        <div className="min-w-0 flex-1">
                          <OssShimmerBar />
                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                            <OssShimmerBar width={110} tone="caption" />
                            <OssShimmerBar width={36} tone="caption" />
                            <OssShimmerBar width={28} tone="caption" />
                            <OssShimmerBar width={72} tone="caption" />
                          </div>
                        </div>
                        <Placeholder className="h-3.5 w-3.5 shrink-0 rounded-sm" />
                      </div>
                    ))
                  : ossError && !contributions
                    ? (
                        <LoadError
                          what="contributions"
                          onRetry={retryOssContributions}
                          className="py-6"
                        />
                      )
                    : contributions?.map((c) => (
                  <a
                    key={c.id}
                    href={c.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group/row flex items-center gap-3 p-3 rounded-[var(--radius-control)] border border-[var(--border-subtle)] hover:border-[var(--accent)] transition-colors"
                  >
                    <img
                      src={c.orgLogo}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      className="size-8 shrink-0 rounded-full object-cover bg-[var(--surface-raised)]"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="type-body-sm font-bold truncate group-hover/row:text-[var(--accent)] transition-colors">
                        {c.title}
                      </p>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 type-caption text-[var(--text-tertiary)] mt-1">
                        <span className="truncate">{c.repoName}</span>
                        <span className="flex items-center gap-1 shrink-0">
                          <Star size={12} aria-hidden="true" />
                          {c.repoStars.toLocaleString()}
                        </span>
                        <span className="flex items-center gap-1 shrink-0">
                          <MessageCircle size={12} aria-hidden="true" />
                          {c.commentCount}
                        </span>
                        <span className="shrink-0">
                          {formatContributionDate(c.createdAt)}
                        </span>
                      </div>
                    </div>
                    <ExternalLink
                      size={14}
                      className="shrink-0 text-[var(--text-tertiary)] group-hover/row:text-[var(--accent)] transition-colors"
                      aria-hidden="true"
                    />
                  </a>
                ))}
              </div>
            </div>
          ) : (
            selectedItem && (
              <div onTouchStart={handleTouchStart} onTouchEnd={handleTouchEnd}>
                <m.div
                  key={selectedItem.id}
                  className="flex flex-col gap-6"
                  initial={navDirection ? { opacity: 0, x: navDirection * 16 } : false}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.2, ease: [0.2, 0.8, 0.2, 1] }}
                >
                  <h2 id="project-modal-title" className="pr-24">
                    {selectedItem.data.name}
                  </h2>
                  <TechStack techstack={selectedItem.data.techstack} />
                  <div className="prose max-w-none">
                    <ProjectCardContent html={getProcessedContent(selectedItem.content || "")} />
                  </div>
                </m.div>
                {prevProject && nextProject && (
                  <nav
                    aria-label="More projects"
                    className="mt-8 pt-5 border-t border-[var(--border-subtle)] grid grid-cols-2 gap-3"
                  >
                    <button
                      type="button"
                      onClick={() => goToProject(-1)}
                      className="project-nav-btn group/nav text-left"
                      aria-label={`Previous project: ${prevProject.data.name}`}
                    >
                      <span className="type-caption text-[var(--text-tertiary)] flex items-center gap-1">
                        <ChevronLeft size={14} aria-hidden="true" />
                        Previous
                      </span>
                      <span className="type-body-sm font-bold truncate group-hover/nav:text-[var(--accent)] transition-colors">
                        {prevProject.data.name}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => goToProject(1)}
                      className="project-nav-btn group/nav text-right items-end"
                      aria-label={`Next project: ${nextProject.data.name}`}
                    >
                      <span className="type-caption text-[var(--text-tertiary)] flex items-center gap-1">
                        Next
                        <ChevronRight size={14} aria-hidden="true" />
                      </span>
                      <span className="type-body-sm font-bold truncate group-hover/nav:text-[var(--accent)] transition-colors">
                        {nextProject.data.name}
                      </span>
                    </button>
                  </nav>
                )}
              </div>
            )
          )}
        </BentoModal>
      </div>
    </LazyMotion>
  );
};

export default ProjectsBentoGrid;
