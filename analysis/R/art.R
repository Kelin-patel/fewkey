# Aligned Rank Transform ANOVA on the exported FewKey trials (confirmatory, non-parametric).
#
# The Python report fits LMMs on log WPM and on empirical logits of the error rates. Error rates
# and RTLX are bounded and skewed, so STUDY_PROTOCOL §8 confirms them with ART (Wobbrock, Findlater,
# Gergle & Higgins, CHI 2011) and ART-C contrasts (Elkin, Kay, Higgins & Wobbrock, UIST 2021) on
# per-participant cell means, as in docs/research/methodology-data.md §6.3.
#
# R is not installed on the study laptop, so this script is not part of `fewkey_analysis report`.
# Run it wherever R is available, after `report` has written the tables:
#
#   Rscript analysis/R/art.R [tables dir, default analysis/out/tables]
#
# Packages: ARTool (>= 0.11.2), dplyr, readr.  install.packages(c("ARTool", "dplyr", "readr"))
# Output: <tables>/art_anova.csv (F, df, p, partial eta squared per measure and term) and
#         <tables>/art_contrasts.csv (ART-C contrasts of Keys within Channel, Holm-adjusted within
#         each channel: column p.holm).

suppressPackageStartupMessages({
  library(ARTool)
  library(dplyr)
  library(readr)
})

args <- commandArgs(trailingOnly = TRUE)
tables <- if (length(args) >= 1) args[1] else file.path("analysis", "out", "tables")

# The analysis set of the Python report: included trials of participants who completed at least
# half of their cells (STUDY_PROTOCOL §7; columns `included` and participants.csv `excluded`).
participants <- read_csv(file.path(tables, "participants.csv"), show_col_types = FALSE)
dropped <- participants$participant[participants$excluded]
trials <- read_csv(file.path(tables, "trials.csv"), show_col_types = FALSE) %>%
  filter(included, !participant %in% dropped)

measures <- c("wpm", "msdErrorRate", "wer", "keyErrorRate", "abortedPerChar", "nextsPerWord")
cells <- trials %>%
  group_by(participant, channel, keys, decoder) %>%
  summarise(across(all_of(measures), ~ mean(.x, na.rm = TRUE)), .groups = "drop")

tlx <- read_csv(file.path(tables, "tlx.csv"), show_col_types = FALSE) %>%
  filter(participant %in% unique(trials$participant)) %>%
  group_by(participant, channel, keys, decoder) %>%
  summarise(rtlx = mean(rtlx, na.rm = TRUE), .groups = "drop")
cells <- left_join(cells, tlx, by = c("participant", "channel", "keys", "decoder"))

as_factors <- function(d) {
  mutate(d,
    participant = factor(participant),
    channel = factor(channel, levels = c("mouse", "head", "gaze")),
    keys = factor(keys, levels = c(3, 5, 8)),
    decoder = factor(decoder, levels = c("ngram", "llm"))
  )
}
cells <- as_factors(cells)

anova_rows <- list()
contrast_rows <- list()
for (measure in c(measures, "rtlx")) {
  d <- cells[!is.na(cells[[measure]]), ]
  if (nrow(d) == 0) next
  model <- art(as.formula(paste(measure, "~ channel * keys * decoder + (1 | participant)")), data = d)
  a <- as.data.frame(anova(model))
  a$measure <- measure
  # anova.art names the terms in a `Term` column (its row names are numbers).
  a$term <- if ("Term" %in% names(a)) as.character(a$Term) else rownames(a)
  a$eta2p <- with(a, (F * Df) / (F * Df + Df.res))
  anova_rows[[measure]] <- a
  # ART-C compares every pair of channel × keys cells; keep the pairs within one channel (Keys
  # within Channel, 3 per channel) and Holm-adjust within each channel, as the Python report does.
  # A contrast reads "gaze,3 - gaze,5" (older ARTool versions separate the levels with a space,
  # which emmeans may wrap in parentheses).
  con <- as.data.frame(art.con(model, "channel:keys", adjust = "none"))
  sides <- strsplit(as.character(con$contrast), " - ", fixed = TRUE)
  channel_of <- function(side) sub("[, ].*$", "", gsub("[()]", "", trimws(side)))
  left <- vapply(sides, function(s) channel_of(s[1]), character(1))
  right <- vapply(sides, function(s) channel_of(s[2]), character(1))
  con <- con[left == right, ]
  con$channel <- left[left == right]
  con$p.holm <- ave(con$p.value, con$channel, FUN = function(p) p.adjust(p, method = "holm"))
  con$measure <- measure
  contrast_rows[[measure]] <- con
  cat("\n==", measure, "==\n")
  print(a[, c("term", "F", "Df", "Df.res", "Pr(>F)", "eta2p")], row.names = FALSE)
}

write_csv(bind_rows(anova_rows), file.path(tables, "art_anova.csv"))
write_csv(bind_rows(contrast_rows), file.path(tables, "art_contrasts.csv"))
cat("\nwrote", file.path(tables, "art_anova.csv"), "and", file.path(tables, "art_contrasts.csv"), "\n")
