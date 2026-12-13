import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { useAuth } from "../context/authContext";
import { getOnlineWorkers } from "../services/user.service";
import { getAvailableJobs, assignJob } from "../services/job.service";

import "../css/Operations.css";

function Operations() {
    const { user } = useAuth();
    const role = String(user?.role || "").toLowerCase();
    const canAssign = role === "admin";

    // Job list state.
    const [jobs, setJobs] = useState([]);
    const [workerIds, setWorkerIds] = useState({});
    const [filters, setFilters] = useState({
        category: "",
        city: "",
    });

    const [page, setPage] = useState(0);
    const [loading, setLoading] = useState(true);
    const [busyJobId, setBusyJobId] = useState("");
    const [errorMessage, setErrorMessage] = useState("");
    const [notice, setNotice] = useState("");
    const [reloadVersion, setReloadVersion] = useState(0);

    // Online-worker state.
    const [onlineWorkers, setOnlineWorkers] = useState([]);
    const [workersLoading, setWorkersLoading] = useState(false);
    const [workersLoaded, setWorkersLoaded] = useState(false);
    const [workersError, setWorkersError] = useState("");
    const [workersRefreshVersion, setWorkersRefreshVersion] = useState(0);

    const onlineWorkersLoading =
        workersLoading || (canAssign && !workersLoaded);

    // Fetch jobs without updating React state.
    const fetchJobs = useCallback(
        async (signal) => {
            const params = {
                ...filters,
                page,
            };

            Object.keys(params).forEach((key) => {
                if (params[key] === "") {
                    delete params[key];
                }
            });

            const response = await getAvailableJobs(params, { signal });
            const result = response.data?.data;

            if (!Array.isArray(result)) {
                throw new Error(
                    "The Jobs API returned an unexpected response."
                );
            }

            return result;
        },
        [filters, page]
    );

    // Load jobs and update component state.
    // This function is used by event handlers, not directly by the effect.
    const loadJobs = useCallback(async () => {
        try {
            const result = await fetchJobs();

            setJobs(result);
            setErrorMessage("");
        } catch (error) {
            setErrorMessage(
                error.response?.data?.message ||
                    (error.response
                        ? `Unable to load jobs (${error.response.status}).`
                        : "Could not reach the MahaaFix server.")
            );
        } finally {
            setLoading(false);
        }
    }, [fetchJobs]);

    // Load jobs on the initial render and whenever filters or page change.
    // The request is cancelled when the effect is cleaned up.
    useEffect(() => {
        const controller = new AbortController();
        let active = true;

        fetchJobs(controller.signal)
            .then((result) => {
                if (!active || controller.signal.aborted) {
                    return;
                }

                setJobs(result);
                setErrorMessage("");
            })
            .catch((error) => {
                if (
                    !active ||
                    controller.signal.aborted ||
                    error.code === "ERR_CANCELED"
                ) {
                    return;
                }

                setErrorMessage(
                    error.response?.data?.message ||
                        (error.response
                            ? `Unable to load jobs (${error.response.status}).`
                            : "Could not reach the MahaaFix server.")
                );
            })
            .finally(() => {
                if (active && !controller.signal.aborted) {
                    setLoading(false);
                }
            });

        return () => {
            active = false;
            controller.abort();
        };
    }, [fetchJobs, reloadVersion]);

    // Fetch online workers for administrators and refresh the list every 30 seconds.
    useEffect(() => {
        if (!canAssign) {
            return undefined;
        }

        let active = true;
        let requestInFlight = false;
        const controller = new AbortController();

        async function refreshWorkers() {
            if (requestInFlight) {
                return;
            }

            requestInFlight = true;

            try {
                const response = await getOnlineWorkers({
                    signal: controller.signal,
                });
                const result = response.data?.data;

                if (!Array.isArray(result)) {
                    throw new Error(
                        "The online-worker API returned invalid data."
                    );
                }

                if (active) {
                    setOnlineWorkers(result);
                    setWorkersError("");
                }
            } catch (error) {
                if (
                    !active ||
                    controller.signal.aborted ||
                    error.code === "ERR_CANCELED"
                ) {
                    return;
                }

                setOnlineWorkers([]);
                setWorkersError(
                    error.response?.status === 403
                        ? "Your account isn't authorized to view online workers. Check the admin role and ADMIN_EMAIL allowlist."
                        : error.response?.data?.message ||
                          "Unable to load online workers."
                );
            } finally {
                requestInFlight = false;

                if (active) {
                    setWorkersLoading(false);
                    setWorkersLoaded(true);
                }
            }
        }

        void refreshWorkers();

        const interval = setInterval(
            () => void refreshWorkers(),
            30_000
        );

        return () => {
            active = false;
            controller.abort();
            clearInterval(interval);
        };
    }, [canAssign, workersRefreshVersion]);

    // Update the selected job filters.
    function handleFilterChange(event) {
        const { name, value } = event.target;

        setFilters((current) => ({
            ...current,
            [name]: value,
        }));

        setPage(0);
        setLoading(true);
        setErrorMessage("");
    }

    // Trigger a fresh online-worker request.
    function handleWorkerRefresh() {
        setWorkersLoading(true);
        setWorkersError("");
        setWorkersRefreshVersion((value) => value + 1);
    }

    // Assign a job to a worker selected from the current online-worker list.
    async function handleAssign(event, job) {
        event.preventDefault();

        const id = String(job._id || job.id || "");
        const workerId = (workerIds[id] || "").trim();
        const selectedWorker = onlineWorkers.find(
            (worker) => String(worker._id) === workerId
        );

        if (!selectedWorker) {
            setErrorMessage(
                "Select a worker from the current online-worker list."
            );
            return;
        }

        if (busyJobId) {
            return;
        }

        setBusyJobId(id);
        setErrorMessage("");
        setNotice("");

        try {
            await assignJob(id, workerId, crypto.randomUUID());

            setNotice(`Job "${job.title}" was assigned successfully.`);

            // Refresh the jobs list and online-worker list after assignment.
            setLoading(true);
            setErrorMessage("");

            await loadJobs();
            setWorkersRefreshVersion((value) => value + 1);
        } catch (error) {
            const status = error.response?.status;

            if (status === 403) {
                setErrorMessage(
                    "The backend denied assignment. Verify that this account has admin privileges and is included in the server's ADMIN_EMAIL allowlist."
                );
            } else if (status === 404) {
                setErrorMessage(
                    "The job or worker was not found. Verify both IDs."
                );
            } else if (status === 409) {
                setErrorMessage(
                    error.response?.data?.message ||
                        "The worker may be offline or the job may already have been assigned. Refresh the list."
                );

                setLoading(true);
                await loadJobs();
            } else if (error.request && !error.response) {
                setErrorMessage(
                    "No response was received. The assignment may have succeeded. Refresh the list and inspect the job before trying again."
                );

                setLoading(true);
                await loadJobs();
            } else {
                setErrorMessage(
                    error.response?.data?.message ||
                        "Unable to assign this job."
                );
            }
        } finally {
            setBusyJobId("");
        }
    }

    return (
        <main className="operations-page">
            <div className="operations-container">
                {/* Page heading */}
                <header className="operations-header">
                    <div>
                        <Link to="/dashboard" className="operations-brand">
                            MAHAAFIX / OPERATIONS
                        </Link>

                        <h1>Job assignment</h1>

                        <p>
                            Review newly created jobs and manage assignment
                            operations.
                        </p>
                    </div>

                    <span className="operations-role">{role}</span>
                </header>

                {/* Jobs summary */}
                <section className="operations-summary">
                    <div>
                        <span>Jobs on this page</span>
                        <strong>{loading ? "—" : jobs.length}</strong>
                    </div>

                    <div>
                        <span>Current page</span>
                        <strong>{page + 1}</strong>
                    </div>
                </section>

                {/* Online workers panel: administrators only */}
                {canAssign && (
                    <section className="operations-workers-panel">
                        <header className="operations-workers-heading">
                            <div>
                                <h2>Online workers</h2>
                                <p>
                                    Only workers with recent heartbeats are
                                    listed.
                                </p>
                            </div>

                            <button
                                type="button"
                                className="operations-secondary"
                                disabled={onlineWorkersLoading}
                                onClick={handleWorkerRefresh}
                            >
                                Refresh workers
                            </button>
                        </header>

                        {onlineWorkersLoading && (
                            <p role="status">
                                Checking worker availability...
                            </p>
                        )}

                        {workersError && (
                            <p className="operations-error" role="alert">
                                {workersError}
                            </p>
                        )}

                        {!onlineWorkersLoading &&
                            !workersError &&
                            onlineWorkers.length === 0 && (
                                <div className="operations-empty">
                                    No workers are currently online.
                                </div>
                            )}

                        <div className="operations-workers-grid">
                            {onlineWorkers.map((worker) => (
                                <article
                                    className="operations-worker-card"
                                    key={worker._id}
                                >
                                    <div className="operations-worker-name">
                                        <span
                                            className="operations-online-dot"
                                            aria-hidden="true"
                                        />
                                        <strong>{worker.name}</strong>
                                    </div>

                                    <p>{worker.mobileNumber}</p>

                                    <div className="operations-worker-id">
                                        <span>Worker ID</span>
                                        <code>{worker._id}</code>
                                    </div>

                                    <small>
                                        Last heartbeat:{" "}
                                        {worker.lastHeartbeat
                                            ? new Date(
                                                  worker.lastHeartbeat
                                              ).toLocaleTimeString()
                                            : "Not available"}
                                    </small>
                                </article>
                            ))}
                        </div>
                    </section>
                )}

                {/* Job filters */}
                <section className="operations-filters">
                    <h2>Filter available jobs</h2>

                    <div className="operations-filter-grid">
                        <div className="operations-field">
                            <label htmlFor="operations-category">
                                Category
                            </label>

                            <select
                                id="operations-category"
                                name="category"
                                value={filters.category}
                                onChange={handleFilterChange}
                            >
                                <option value="">All categories</option>
                                <option value="repair">Repair</option>
                                <option value="new-installation">
                                    New installation
                                </option>
                                <option value="inspection">Inspection</option>
                                <option value="cleaning">Cleaning</option>
                                <option value="emergency">Emergency</option>
                            </select>
                        </div>

                        <div className="operations-field">
                            <label htmlFor="operations-city">City</label>

                            <input
                                id="operations-city"
                                name="city"
                                value={filters.city}
                                onChange={handleFilterChange}
                                placeholder="Filter by city"
                            />
                        </div>

                        <div className="operations-filter-actions">
                            <button
                                type="button"
                                className="operations-secondary"
                                disabled={loading}
                                onClick={() => {
                                    setLoading(true);
                                    setErrorMessage("");
                                    setReloadVersion((value) => value + 1);
                                }}
                            >
                                Refresh
                            </button>
                        </div>
                    </div>
                </section>

                {/* Page-level notices and errors */}
                {notice && (
                    <div className="operations-notice" role="status">
                        {notice}
                    </div>
                )}

                {errorMessage && (
                    <div className="operations-error" role="alert">
                        {errorMessage}
                    </div>
                )}

                {!canAssign && (
                    <div className="operations-notice">
                        Your account can view the available jobs here, but the
                        current backend only authorizes assignment through its
                        admin middleware.
                    </div>
                )}

                {/* Available jobs */}
                <section
                    className="operations-results"
                    aria-busy={loading}
                >
                    <div className="operations-results-heading">
                        <h2>Available jobs</h2>

                        {loading && <span role="status">Loading...</span>}
                    </div>

                    {!loading && !errorMessage && jobs.length === 0 && (
                        <div className="operations-empty">
                            <h3>No available jobs</h3>
                            <p>
                                Try another filter or refresh the list.
                            </p>
                        </div>
                    )}

                    {!loading && errorMessage && jobs.length === 0 && (
                        <div className="operations-empty">
                            <p>Jobs could not be loaded.</p>
                        </div>
                    )}

                    <div className="operations-job-list">
                        {jobs.map((job) => {
                            const id = String(job._id || job.id || "");

                            return (
                                <article
                                    className="operations-job-card"
                                    key={id}
                                >
                                    <div className="operations-job-info">
                                        <span className="operations-status">
                                            Created
                                        </span>

                                        <h3>
                                            {job.title || "Untitled job"}
                                        </h3>

                                        <p>
                                            {job.category || "Uncategorized"}
                                            {job.subCategory
                                                ? ` · ${job.subCategory}`
                                                : ""}
                                        </p>

                                        <p>
                                            {[
                                                job.address?.street,
                                                job.address?.city,
                                            ]
                                                .filter(Boolean)
                                                .join(", ") ||
                                                "Location unavailable"}
                                        </p>

                                        <small>Job ID: {id}</small>

                                        <Link to={`/jobs/${id}`}>
                                            Open job details →
                                        </Link>
                                    </div>

                                    {canAssign && (
                                        <form
                                            className="operations-assign-form"
                                            onSubmit={(event) =>
                                                void handleAssign(event, job)
                                            }
                                        >
                                            <label htmlFor={`worker-${id}`}>
                                                Assign to online worker
                                            </label>

                                            <select
                                                id={`worker-${id}`}
                                                value={workerIds[id] || ""}
                                                onChange={(event) =>
                                                    setWorkerIds((current) => ({
                                                        ...current,
                                                        [id]: event.target.value,
                                                    }))
                                                }
                                                required
                                                disabled={
                                                    onlineWorkersLoading ||
                                                    Boolean(busyJobId) ||
                                                    onlineWorkers.length === 0
                                                }
                                            >
                                                <option value="">
                                                    Select a worker
                                                </option>

                                                {onlineWorkers.map((worker) => (
                                                    <option
                                                        key={worker._id}
                                                        value={worker._id}
                                                    >
                                                        {worker.name} —{" "}
                                                        {worker.mobileNumber} —{" "}
                                                        {worker._id}
                                                    </option>
                                                ))}
                                            </select>

                                            <small>
                                                The backend checks availability
                                                again when you assign.
                                            </small>

                                            <button
                                                className="operations-primary"
                                                type="submit"
                                                disabled={Boolean(busyJobId)}
                                            >
                                                {busyJobId === id
                                                    ? "Assigning..."
                                                    : "Assign worker"}
                                            </button>
                                        </form>
                                    )}
                                </article>
                            );
                        })}
                    </div>

                    {/* Pagination */}
                    <nav
                        className="operations-pagination"
                        aria-label="Job pages"
                    >
                        <button
                            className="operations-secondary"
                            disabled={loading || page === 0}
                            onClick={() => {
                                setLoading(true);
                                setErrorMessage("");
                                setPage((current) =>
                                    Math.max(0, current - 1)
                                );
                            }}
                        >
                            Previous
                        </button>

                        <span>Page {page + 1}</span>

                        <button
                            className="operations-secondary"
                            disabled={loading || jobs.length < 20}
                            onClick={() => {
                                setLoading(true);
                                setErrorMessage("");
                                setPage((current) => current + 1);
                            }}
                        >
                            Next
                        </button>
                    </nav>
                </section>
            </div>
        </main>
    );
}

export default Operations;
