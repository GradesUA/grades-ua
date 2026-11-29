import { tooltip, escapeHtml } from "./tooltip.js";
import { t, formatNumber, formatGrade } from "../i18n.js";

const displayLabel = label => label === "Unknown" ? t("common.unknown") : label;

const MARGIN = { top: 28, right: 24, bottom: 24, left: 310 };
const COMPACT_WIDTH = 520;
const COMPACT_ROW = 40;
const LABEL_BLOCK = 15;
const COLOR_LEFT = "#e03030";  // Fail / Unassessed
const COLOR_RIGHT = "#22C55E"; // Approved

function halfRoundedBarPath(x, y, width, height, radius, side) {
    if (width <= 0) return "";
    const r = Math.min(radius, width, height / 2);

    if (side === "left") {
        return `
            M ${x + r},${y}
            H ${x + width}
            V ${y + height}
            H ${x + r}
            Q ${x},${y + height} ${x},${y + height - r}
            V ${y + r}
            Q ${x},${y} ${x + r},${y}
            Z
        `;
    }

    return `
        M ${x},${y}
        H ${x + width - r}
        Q ${x + width},${y} ${x + width},${y + r}
        V ${y + height - r}
        Q ${x + width},${y + height} ${x + width - r},${y + height}
        H ${x}
        Z
    `;
}

export function createDivergingBarChart(container, { onSelect } = {}) {
    let currentData = [];
    let selectedLabel = null;

    const svg = d3.select(container)
        .append("svg")
        .attr("class", "chart-svg");

    const observer = new ResizeObserver(() => render());
    observer.observe(container);

    function render() {
        const width = container.getBoundingClientRect().width;
        const compact = width < COMPACT_WIDTH;
        const rowCount = currentData?.length ?? 0;
        container.style.minHeight = compact && rowCount ? `${MARGIN.top + MARGIN.bottom + rowCount * COMPACT_ROW}px` : "";
        const height = container.getBoundingClientRect().height;
        if (width <= 0 || height <= 0) return;

        svg.selectAll("*").remove();

        if (!currentData || currentData.length === 0) {
            svg.append("text")
                .attr("class", "empty-message")
                .attr("x", width / 2)
                .attr("y", height / 2)
                .attr("text-anchor", "middle")
                .text(t("common.noSelectionData"));
            return;
        }

        const leftMargin = compact ? 8 : Math.min(MARGIN.left, Math.max(130, width * 0.36));
        const innerW = Math.max(120, width - leftMargin - (compact ? 8 : MARGIN.right));
        const innerH = height - MARGIN.top - MARGIN.bottom;

        const g = svg.append("g")
            .attr("transform", `translate(${leftMargin},${MARGIN.top})`);

        const x = d3.scaleLinear()
            .domain([-125, 115])
            .range([0, innerW]);

        const y = d3.scaleBand()
            .domain(currentData.map(d => d.label))
            .range([0, innerH])
            .padding(compact ? 0.1 : 0.32);

        const labelBlock = compact ? LABEL_BLOCK : 0;
        const barHeight = Math.max(6, Math.min(y.bandwidth() - labelBlock, compact ? 18 : 32));
        const yOffset = labelBlock + (y.bandwidth() - labelBlock - barHeight) / 2;
        const centerX = x(0);

        g.append("text")
            .attr("x", compact ? 0 : centerX - 8)
            .attr("y", -10)
            .attr("text-anchor", compact ? "start" : "end")
            .attr("font-size", compact ? "10px" : "10.5px")
            .attr("font-weight", "700")
            .attr("fill", COLOR_LEFT)
            .text(t("diverging.fail"));

        g.append("text")
            .attr("x", compact ? innerW : centerX + 8)
            .attr("y", -10)
            .attr("text-anchor", compact ? "end" : "start")
            .attr("font-size", compact ? "10px" : "10.5px")
            .attr("font-weight", "700")
            .attr("fill", COLOR_RIGHT)
            .text(t("diverging.pass"));

        [-50, 50].forEach(tick => {
            g.append("line")
                .attr("x1", x(tick))
                .attr("x2", x(tick))
                .attr("y1", 0)
                .attr("y2", innerH)
                .style("stroke", "var(--grid)")
                .attr("stroke-dasharray", "3 3");
        });

        const hasSelection = selectedLabel !== null;
        const rows = g.selectAll("g.div-row")
            .data(currentData)
            .join("g")
            .attr("class", "div-row")
            .attr("transform", d => `translate(0, ${y(d.label)})`)
            .style("opacity", d => (!hasSelection || d.label === selectedLabel) ? 1 : 0.35);

        rows.filter(d => d.label === selectedLabel)
            .append("rect")
            .attr("x", -leftMargin + 2)
            .attr("y", 2)
            .attr("width", width - 4)
            .attr("height", y.bandwidth() - 4)
            .attr("rx", 6)
            .style("fill", "var(--accent-soft)")
            .style("stroke", "var(--accent-border)");

        // caption
        const maxLabelWidth = compact ? innerW : leftMargin - 22;
        const addCaptions = groups => groups.append("text")
            .attr("x", compact ? 0 : -16)
            .attr("y", compact ? 11 : yOffset + barHeight / 2)
            .attr("dy", compact ? null : "0.35em")
            .attr("text-anchor", compact ? "start" : "end")
            .attr("font-size", "10.5px")
            .attr("font-weight", d => d.label === selectedLabel ? "700" : "600")
            .style("fill", "var(--blue)")
            .style("paint-order", compact ? "stroke" : null)
            .style("stroke", compact ? "var(--white)" : null)
            .style("stroke-width", compact ? "3px" : null)
            .each(function(d) {
                const textEl = d3.select(this);
                const suffix = ` (${formatNumber(d.total)})`;
                let label = displayLabel(d.label);

                textEl.text(label + suffix);
                while (this.getComputedTextLength() > maxLabelWidth && label.length > 3) {
                    label = label.slice(0, -1).trimEnd();
                    textEl.text(`${label}…${suffix}`);
                }
            });
        if (!compact) addCaptions(rows);

        // left bar
        rows.append("path")
            .attr("d", d => {
                const bx = x(-d.failPct);
                const bw = Math.max(0, centerX - bx);
                return halfRoundedBarPath(bx, yOffset, bw, barHeight, 4, "left");
            })
            .attr("fill", COLOR_LEFT)
            .attr("fill-opacity", 0.9);

        // right bar
        rows.append("path")
            .attr("d", d => {
                const bw = Math.max(0, x(d.passPct) - centerX);
                return halfRoundedBarPath(centerX, yOffset, bw, barHeight, 4, "right");
            })
            .attr("fill", COLOR_RIGHT)
            .attr("fill-opacity", 0.9);

        // left %
        rows.append("text")
            .attr("x", d => x(-d.failPct) - 5)
            .attr("y", yOffset + barHeight / 2)
            .attr("dy", "0.35em")
            .attr("text-anchor", "end")
            .attr("font-size", "10.5px")
            .attr("font-weight", "700")
            .attr("fill", COLOR_LEFT)
            .text(d => d.failPct > 0 ? `${Math.round(d.failPct)}%` : "");

        // right %
        rows.append("text")
            .attr("x", d => x(d.passPct) + 5)
            .attr("y", yOffset + barHeight / 2)
            .attr("dy", "0.35em")
            .attr("text-anchor", "start")
            .attr("font-size", "10.5px")
            .attr("font-weight", "700")
            .attr("fill", COLOR_RIGHT)
            .text(d => d.passPct > 0 ? `${Math.round(d.passPct)}%` : "");

        // central axis
        g.append("line")
            .attr("x1", centerX)
            .attr("x2", centerX)
            .attr("y1", -4)
            .attr("y2", innerH)
            .style("stroke", "var(--blue)")
            .attr("stroke-width", 2);

        if (compact) {
            addCaptions(g.append("g").attr("pointer-events", "none")
                .selectAll("g").data(currentData).join("g")
                .attr("transform", d => `translate(0, ${y(d.label)})`)
                .style("opacity", d => (!hasSelection || d.label === selectedLabel) ? 1 : 0.35));
        }

        // tooltip
        rows.append("rect")
            .attr("x", -leftMargin)
            .attr("y", 0)
            .attr("width", width)
            .attr("height", y.bandwidth())
            .attr("fill", "transparent")
            .style("cursor", onSelect ? "pointer" : "default")
            .on("click", (_, d) => {
                if (!onSelect) return;
                onSelect(selectedLabel === d.label ? null : d.label);
            })
            .on("mouseenter", (event, d) => {
                tooltip.show(
                    `<strong>${escapeHtml(displayLabel(d.label))}</strong>
                    ${t("diverging.approved")}: <b>${formatNumber(d.passPct, 1)}%</b> (${formatNumber(d.passed)})<br>
                    ${t("diverging.failed")}: <b>${formatNumber(d.failPct, 1)}%</b> (${formatNumber(d.failed)})<br>
                    ${d.meanGrade !== null ? `${t("chart.meanGrade")}: <b>${formatGrade(d.meanGrade)}</b><br>` : ""}
                    <span class="muted">${t("diverging.total")}: ${formatNumber(d.total)}${onSelect ? ` · ${t("diverging.clickToFilter")}` : ""}</span>`,
                    event
                );
            })
            .on("mousemove", event => tooltip.move(event))
            .on("mouseleave", () => tooltip.hide());
    }

    return {
        update(data, activeLabel = null) {
            currentData = data;
            selectedLabel = activeLabel;
            render();
        },
        destroy() {
            observer.disconnect();
            tooltip.hide();
        },
    };
}