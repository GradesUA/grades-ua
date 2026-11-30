import { tooltip, escapeHtml, formatPercent } from "./tooltip.js";
import { t, formatGrade, formatNumber } from "../i18n.js";

const MARGIN = { top: 12, right: 24, bottom: 32, left: 48 };
const DEGREE_COLOR = "var(--blue)";
const HOVER_DISTANCE = 14;
const AVERAGE_KEY = "__average";
const AVERAGE_PENALTY = 4;
const METRICS = {
    pass: { value: p => p.passRate, domain: [0, 1], tick: d3.format(".0%"), format: formatPercent },
    fail: { value: p => p.failRate, domain: [0, 1], tick: d3.format(".0%"), format: formatPercent },
    grade: { value: p => p.meanGrade, domain: [10, 20], tick: d => formatNumber(d), format: formatGrade },
};

// logic for the line chart is in src/js/metrics.js, this file is only for rendering
export function createLineChart(container, { onHover = () => {}, onCourseClick = null, onAverageClick = null } = {}) {
    const root = d3.select(container);
    const svg = root.append("svg").attr("class", "chart-svg");
    const gridGroup = svg.append("g").attr("class", "grid");
    const xAxisGroup = svg.append("g").attr("class", "axis");
    const yAxisGroup = svg.append("g").attr("class", "axis");
    const seriesGroup = svg.append("g");
    const crosshair = svg.append("line").attr("class", "crosshair").style("display", "none");
    const focusGroup = svg.append("g").attr("pointer-events", "none");
    const overlay = svg.append("rect").attr("fill", "transparent");

    let current = null;
    let currentHover = null;
    let pointerType = "mouse";
    let armedCourse = null;
    // fade every line except the hovered course
    function applyHover() {
        seriesGroup.classed("is-hovering", currentHover !== null);
        seriesGroup.selectAll("g.series").classed("hovered", d => d.key === currentHover);
        seriesGroup.selectAll("g.series.hovered").raise();
    }

    // course line closest to the pointer
    function nearestSeries(x, y, pointerX, pointerY) {
        const at = Math.min(current.toYear, Math.max(current.fromYear, x.invert(pointerX)));
        let best = null;
        for (const series of seriesList()) {
            const before = series.points.find(p => p.year === Math.floor(at));
            const after = series.points.find(p => p.year === Math.ceil(at));
            const v0 = before && metric().value(before);
            const v1 = after && metric().value(after);
            if (v0 == null || v1 == null) continue;
            const rate = v0 + (v1 - v0) * (at - Math.floor(at));
            const gap = Math.abs(y(rate) - pointerY);
            const distance = gap + (series.key === AVERAGE_KEY ? AVERAGE_PENALTY : 0);
            if (gap <= HOVER_DISTANCE && (!best || distance < best.distance)) best = { key: series.key, distance };
        }
        return best?.key ?? null;
    }

    const metric = () => METRICS[current.metric] ?? METRICS.pass;

    // the average is drawn first so the course lines sit on top of it
    function seriesList() {
        const courses = current.courses ?? [];
        return [
            { key: AVERAGE_KEY, color: DEGREE_COLOR, dashed: courses.length > 0, ...current.degree },
            ...courses.map(c => ({ key: c.label, dashed: false, ...c })),
        ];
    }

    function render() {
        if (!current) return;
        const width = Math.max(container.clientWidth, 260);
        const height = Math.max(container.clientHeight, 180);
        svg.attr("viewBox", `0 0 ${width} ${height}`);

        const { fromYear, toYear } = current;
        const xDomain = fromYear === toYear ? [fromYear - 0.5, toYear + 0.5] : [fromYear, toYear];
        const x = d3.scaleLinear().domain(xDomain).range([MARGIN.left, width - MARGIN.right]);
        const { value, domain, tick, format } = metric();
        const has = p => value(p) != null;
        const y = d3.scaleLinear().domain(domain).range([height - MARGIN.bottom, MARGIN.top]);
        const years = d3.range(fromYear, toYear + 1);
        const tickStep = Math.max(1, Math.ceil(36 / ((width - MARGIN.left - MARGIN.right) / years.length)));
        const transition = svg.transition().duration(400);

        gridGroup.selectAll("line").data(y.ticks(5)).join("line")
            .attr("x1", MARGIN.left).attr("x2", width - MARGIN.right)
            .attr("y1", d => y(d)).attr("y2", d => y(d));
        xAxisGroup.attr("transform", `translate(0,${height - MARGIN.bottom})`)
            .call(d3.axisBottom(x).tickValues(years.filter((_, i) => i % tickStep === 0))
                .tickFormat(d3.format("d")).tickSizeOuter(0));
        yAxisGroup.attr("transform", `translate(${MARGIN.left},0)`)
            .call(d3.axisLeft(y).ticks(5).tickFormat(tick).tickSizeOuter(0));

        const line = d3.line().defined(has).x(d => x(d.year)).y(d => y(value(d)));
        seriesGroup.selectAll("g.series").data(seriesList(), d => d.key).join(
            enter => {
                const g = enter.append("g").attr("class", "series");
                g.append("path").attr("class", "series-line").attr("fill", "none").attr("stroke-width", 2.5);
                return g;
            },
            update => update,
            exit => exit.remove(),
        ).each(function (d) {
            const g = d3.select(this);
            g.select("path").style("stroke", d.color)
                .attr("stroke-dasharray", d.dashed ? "6 4" : null)
                .transition(transition).attr("d", line(d.points));
            g.selectAll("circle").data(d.points.filter(has), p => p.year).join("circle")
                .attr("r", 3.5).style("fill", d.color).attr("cx", p => x(p.year)).attr("cy", p => y(value(p)));
        }).order();
        applyHover();

        overlay.attr("x", MARGIN.left).attr("y", MARGIN.top)
            .attr("width", width - MARGIN.left - MARGIN.right).attr("height", height - MARGIN.top - MARGIN.bottom)
            .on("mousemove", event => {
                const [pointerX, pointerY] = d3.pointer(event);
                const near = nearestSeries(x, y, pointerX, pointerY);
                const onAverage = near === AVERAGE_KEY;
                const hint = onAverage ? (onAverageClick && "line.openDepartment") : (near && onCourseClick && "line.openCourse");
                onHover(onAverage ? null : near);
                overlay.style("cursor", hint ? "pointer" : null);
                const year = Math.min(toYear, Math.max(fromYear, Math.round(x.invert(pointerX))));
                crosshair.style("display", null).attr("x1", x(year)).attr("x2", x(year))
                    .attr("y1", MARGIN.top).attr("y2", height - MARGIN.bottom);

                const rows = seriesList().map(series => ({ series, point: series.points.find(p => p.year === year) }));
                focusGroup.selectAll("circle").data(rows.filter(r => r.point && has(r.point)), r => r.series.key)
                    .join("circle").attr("r", 6).style("fill", "var(--white)").attr("stroke-width", 2.5)
                    .style("stroke", r => r.series.color).attr("cx", x(year)).attr("cy", r => y(value(r.point)));

                tooltip.show(`<strong>${year}</strong>` + rows.map(({ series, point }) => `
                    <div class="${series.key === currentHover ? "tooltip-hovered" : ""}"><span class="swatch" style="background:${series.color}"></span>${escapeHtml(series.label)}:
                    <b>${point && has(point) ? format(value(point)) : t("line.noData")}</b>
                    ${point && point.enrolled ? `<span class="muted">${point.meanGrade !== null && current.metric !== "grade"
                        ? t("line.enrolledMean", { n: point.enrolled, grade: formatGrade(point.meanGrade) })
                        : t("line.enrolled", { n: point.enrolled })}</span>` : ""}</div>`).join("")
                    + (hint ? `<div class="muted">${t(pointerType === "mouse" ? hint : `${hint}Touch`)}</div>` : ""), event);
            })
            .on("pointerdown", event => { pointerType = event.pointerType || "mouse"; })
            .on("click", event => {
                const [pointerX, pointerY] = d3.pointer(event);
                const near = nearestSeries(x, y, pointerX, pointerY);
                if (pointerType !== "mouse" && near !== armedCourse) {
                    armedCourse = near;
                    return;
                }
                armedCourse = null;
                if (near === AVERAGE_KEY && onAverageClick) {
                    tooltip.hide();
                    onAverageClick();
                } else if (near && near !== AVERAGE_KEY && onCourseClick) {
                    tooltip.hide();
                    onCourseClick(near);
                }
            })
            .on("mouseleave", () => {
                crosshair.style("display", "none");
                focusGroup.selectAll("circle").remove();
                tooltip.hide();
                onHover(null);
            });
    }

    new ResizeObserver(() => render()).observe(container);

    return {
        update(data) {
            current = data;
            render();
        },
        highlight(course) {
            currentHover = course;
            applyHover();
        },
    };
}
