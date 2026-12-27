import { DraftForm } from "../DraftForm";
import { ActionLabel } from "../ActionLabel";
import { LoadError } from "../LoadError";
import { InlineSkeleton } from "../InlineSkeleton";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { EmptyState } from "../EmptyState";
import { ToastBanner } from "../ToastBanner";
import { ApiProblemError } from "../../lib/apiClient";
import { queryKeys } from "../../lib/queryKeys";
import {
  formatInrPaise,
  ownerV3Api,
  rupeesToPaise,
  type ExpenseCategory,
} from "../../lib/v3ApiClient";

interface OwnerFinancialsPanelProps {
  clinicId: string;
  clinicName: string;
  staffMembers: Array<{ user_id: string; full_name: string; roleLabel: string }>;
}

export function OwnerFinancialsPanel({
  clinicId,
  clinicName,
  staffMembers,
}: OwnerFinancialsPanelProps) {
  const queryClient = useQueryClient();

  const [feedback, setFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [payStaffId, setPayStaffId] = useState("");
  const [payPeriod, setPayPeriod] = useState(() => new Date().toISOString().slice(0, 7));
  const [baseRupees, setBaseRupees] = useState("40000");
  const [allowRupees, setAllowRupees] = useState("4000");
  const [deductRupees, setDeductRupees] = useState("2000");
  const [payingId, setPayingId] = useState<string | null>(null);
  const [payRef, setPayRef] = useState("");

  const [expCategory, setExpCategory] = useState<ExpenseCategory>("equipment");
  const [expVendor, setExpVendor] = useState("");
  const [expDesc, setExpDesc] = useState("");
  const [expRupees, setExpRupees] = useState("");
  const [expDate, setExpDate] = useState(() => new Date().toISOString().slice(0, 10));

  const analyticsQuery = useQuery({
    queryKey: queryKeys.owner.financialAnalytics(),
    queryFn: ({ signal }) => ownerV3Api.getFinancialAnalytics(signal),
    retry: false,
  });

  const payrollQuery = useQuery({
    queryKey: queryKeys.owner.payroll(clinicId),
    queryFn: ({ signal }) => ownerV3Api.listFacilityPayroll(clinicId, signal),
    enabled: Boolean(clinicId),
    retry: false,
  });

  const expensesQuery = useQuery({
    queryKey: queryKeys.owner.expenses(clinicId),
    queryFn: ({ signal }) => ownerV3Api.listFacilityExpenses(clinicId, signal),
    enabled: Boolean(clinicId),
    retry: false,
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.owner.financialAnalytics() });
    void queryClient.invalidateQueries({ queryKey: queryKeys.owner.payroll(clinicId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.owner.expenses(clinicId) });
  };

  const createPayrollMutation = useMutation({
    mutationFn: () =>
      ownerV3Api.createFacilityPayroll(clinicId, {
        staff_user_id: payStaffId,
        pay_period: payPeriod,
        base_salary_paise: rupeesToPaise(baseRupees),
        allowances_paise: rupeesToPaise(allowRupees),
        deductions_paise: rupeesToPaise(deductRupees),
      }),
    onSuccess: (pr) => {
      setActionError(null);
      setFeedback(`Created payroll for ${pr.staff_name} (${pr.pay_period}).`);
      refresh();
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to create payroll.");
    },
  });

  const markPaidMutation = useMutation({
    mutationFn: (id: string) => ownerV3Api.markFacilityPayrollPaid(clinicId, id, payRef.trim()),
    onSuccess: () => {
      setActionError(null);
      setFeedback("Payroll marked paid.");
      setPayingId(null);
      setPayRef("");
      refresh();
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to mark payroll paid.");
    },
  });

  const createExpenseMutation = useMutation({
    mutationFn: () =>
      ownerV3Api.createFacilityExpense(clinicId, {
        category: expCategory,
        vendor_name: expVendor.trim(),
        description: expDesc.trim(),
        amount_paise: rupeesToPaise(expRupees),
        expense_date: expDate,
        receipt_reference: "",
      }),
    onSuccess: (ex) => {
      setActionError(null);
      setFeedback(`Logged facility expense (${ex.vendor_name}).`);
      setExpVendor("");
      setExpDesc("");
      setExpRupees("");
      refresh();
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to record expense.");
    },
  });

  const reviewExpenseMutation = useMutation({
    mutationFn: (p: { id: string; decision: "approved" | "rejected" }) =>
      ownerV3Api.reviewFacilityExpense(clinicId, p.id, p.decision),
    onSuccess: (ex) => {
      setActionError(null);
      setFeedback(`Expense marked ${ex.status}.`);
      refresh();
    },
  });

  const pnl = analyticsQuery.data;

  return (
    <div style={{ display: "grid", gap: "1.2rem" }} data-testid="owner-financials-panel">
      {feedback && (
        <ToastBanner tone="info" message={feedback} onDismiss={() => setFeedback(null)} />
      )}
      {actionError && (
        <ToastBanner tone="error" message={actionError} onDismiss={() => setActionError(null)} />
      )}

      <section className="cs-card">
        <h2>Multi-Hospital P&amp;L Overview (Zero-PHI)</h2>
        {!pnl ? (
          analyticsQuery.isError ? <LoadError retry={() => void analyticsQuery.refetch()} /> : <InlineSkeleton label="Loading financial analytics..." />
        ) : (
          <>
            <div className="cs-kpi-grid">
              <div className="cs-kpi-card">
                <span className="cs-kpi-label">Clinic Revenue</span>
                <span className="cs-kpi-value">{formatInrPaise(pnl.total_clinic_revenue_paise)}</span>
              </div>
              <div className="cs-kpi-card">
                <span className="cs-kpi-label">Pharmacy Revenue</span>
                <span className="cs-kpi-value">
                  {formatInrPaise(pnl.total_pharmacy_revenue_paise)}
                </span>
              </div>
              <div className="cs-kpi-card">
                <span className="cs-kpi-label">Paid Payroll</span>
                <span className="cs-kpi-value">{formatInrPaise(pnl.total_payroll_paid_paise)}</span>
              </div>
              <div className="cs-kpi-card">
                <span className="cs-kpi-label">Approved Expenses</span>
                <span className="cs-kpi-value">
                  {formatInrPaise(pnl.total_expenses_approved_paise)}
                </span>
              </div>
              <div className="cs-kpi-card">
                <span className="cs-kpi-label">Net Operating Balance</span>
                <span className="cs-kpi-value">{formatInrPaise(pnl.net_operating_paise)}</span>
              </div>
            </div>
          </>
        )}
      </section>

      <section className="cs-card">
        <h3>Staff Payroll — {clinicName}</h3>
        <DraftForm
          draft="staff-payroll" clinic={clinicId}
          fields={{
            payStaffId: [payStaffId, setPayStaffId],
            payPeriod: [payPeriod, setPayPeriod],
            baseRupees: [baseRupees, setBaseRupees],
            allowRupees: [allowRupees, setAllowRupees],
            deductRupees: [deductRupees, setDeductRupees],
          }}
          className="cs-form"
          style={{ marginBottom: "1rem" }}
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            createPayrollMutation.mutate();
          }}
        >
          <div className="cs-grid-2">
            <label className="cs-field">
              <span>Facility Staff Member</span>
              <select
                required
                value={payStaffId}
                onChange={(e) => setPayStaffId(e.target.value)}
              >
                <option value="">Select team member...</option>
                {staffMembers.map((st) => (
                  <option key={st.user_id} value={st.user_id}>
                    {st.full_name} ({st.roleLabel})
                  </option>
                ))}
              </select>
            </label>
            <label className="cs-field">
              <span>Pay Period (YYYY-MM)</span>
              <input
                required
                pattern="\d{4}-\d{2}"
                value={payPeriod}
                onChange={(e) => setPayPeriod(e.target.value)}
              />
            </label>
            <label className="cs-field">
              <span>Base Salary (INR)</span>
              <input type="number" min="0" required value={baseRupees} onChange={(e) => setBaseRupees(e.target.value)} />
            </label>
            <label className="cs-field">
              <span>Allowances / Deductions (INR)</span>
              <div className="cs-action-row">
                <input type="number" min="0" value={allowRupees} onChange={(e) => setAllowRupees(e.target.value)} aria-label="Allowances INR" />
                <input type="number" min="0" value={deductRupees} onChange={(e) => setDeductRupees(e.target.value)} aria-label="Deductions INR" />
              </div>
            </label>
          </div>
          <button type="submit" className="cs-btn cs-btn-primary" disabled={createPayrollMutation.isPending}>
            <ActionLabel pending={createPayrollMutation.isPending} idle="Add Payroll Record" busy="Saving..." />
          </button>
        </DraftForm>

        {payrollQuery.isLoading ? (
          <InlineSkeleton label="Loading records..." />
        ) : payrollQuery.isError && !payrollQuery.data ? (
          <LoadError retry={() => void payrollQuery.refetch()} />
        ) : (payrollQuery.data?.items ?? []).length === 0 ? (
          <EmptyState title="No payroll entries" description="Add staff payroll entries above." />
        ) : (
          <div className="cs-record-list">
            {payrollQuery.data!.items.map((pr) => (
              <article key={pr.id} className="cs-record-item">
                <div className="cs-record-header">
                  <div>
                    <strong>{pr.staff_name}</strong> ({pr.pay_period}) ·{" "}
                    <strong>{formatInrPaise(pr.net_pay_paise)}</strong>
                  </div>
                  <span className="cs-status-pill">{pr.status}</span>
                </div>
                {pr.status === "pending" && payingId !== pr.id && (
                  <button
                    type="button"
                    className="cs-btn cs-btn-secondary"
                    style={{ marginTop: "0.4rem" }}
                    onClick={() => setPayingId(pr.id)}
                  >
                    Mark Paid
                  </button>
                )}
                {payingId === pr.id && (
                  <DraftForm
                    draft="staff-paid" clinic={clinicId} context={pr.id}
                    fields={{
                      payRef: [payRef, setPayRef],
                    }}
                    className="cs-inline-form"
                    style={{ marginTop: "0.5rem" }}
                    onSubmit={(e) => {
                      e.preventDefault();
                      markPaidMutation.mutate(pr.id);
                    }}
                  >
                    <input
                      required
                      minLength={3}
                      placeholder="UTR / Reference"
                      value={payRef}
                      onChange={(e) => setPayRef(e.target.value)}
                    />
                    <button type="submit" className="cs-btn cs-btn-primary" disabled={markPaidMutation.isPending}>
                      <ActionLabel pending={markPaidMutation.isPending} idle="Confirm" busy="Saving..." />
                    </button>
                  </DraftForm>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="cs-card">
        <h3>Expenses Ledger — {clinicName}</h3>
        <DraftForm
          draft="expense" clinic={clinicId}
          fields={{
            expCategory: [expCategory, setExpCategory],
            expVendor: [expVendor, setExpVendor],
            expRupees: [expRupees, setExpRupees],
            expDate: [expDate, setExpDate],
            expDesc: [expDesc, setExpDesc],
          }}
          className="cs-form"
          style={{ marginBottom: "1rem" }}
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            createExpenseMutation.mutate();
          }}
        >
          <div className="cs-grid-2">
            <label className="cs-field">
              <span>Category</span>
              <select value={expCategory} onChange={(e) => setExpCategory(e.target.value as ExpenseCategory)}>
                <option value="equipment">Equipment</option>
                <option value="supplies">Supplies</option>
                <option value="utilities">Utilities</option>
                <option value="rent">Rent</option>
                <option value="maintenance">Maintenance</option>
                <option value="other">Other</option>
              </select>
            </label>
            <label className="cs-field">
              <span>Vendor</span>
              <input required minLength={2} value={expVendor} onChange={(e) => setExpVendor(e.target.value)} />
            </label>
            <label className="cs-field">
              <span>Amount (INR)</span>
              <input type="number" min="1" required value={expRupees} onChange={(e) => setExpRupees(e.target.value)} />
            </label>
            <label className="cs-field">
              <span>Date</span>
              <input type="date" required value={expDate} onChange={(e) => setExpDate(e.target.value)} />
            </label>
          </div>
          <label className="cs-field">
            <span>Description</span>
            <input required minLength={3} value={expDesc} onChange={(e) => setExpDesc(e.target.value)} />
          </label>
          <button type="submit" className="cs-btn cs-btn-secondary" disabled={createExpenseMutation.isPending}>
            <ActionLabel pending={createExpenseMutation.isPending} idle="Record Facility Expense" busy="Saving..." />
          </button>
        </DraftForm>

        {expensesQuery.isLoading && <InlineSkeleton label="Loading facility expenses..." />}
        {expensesQuery.isError && !expensesQuery.data && <LoadError retry={() => void expensesQuery.refetch()} />}
        {expensesQuery.data?.items.length === 0 && (
          <EmptyState title="No expenses recorded" description="Use the form above to record a facility expense." />
        )}
        {(expensesQuery.data?.items ?? []).map((ex) => (
          <div key={ex.id} className="cs-member-row" style={{ marginBottom: "0.45rem" }}>
            <div>
              <strong>{ex.vendor_name}</strong> · {formatInrPaise(ex.amount_paise)} ({ex.status})
            </div>
            {ex.status === "recorded" && (
              <div className="cs-action-row">
                <button
                  type="button"
                  className="cs-btn cs-btn-secondary"
                  disabled={reviewExpenseMutation.isPending}
                  onClick={() => reviewExpenseMutation.mutate({ id: ex.id, decision: "approved" })}
                >
                  Approve
                </button>
                <button
                  type="button"
                  className="cs-btn cs-btn-quiet"
                  disabled={reviewExpenseMutation.isPending}
                  onClick={() => reviewExpenseMutation.mutate({ id: ex.id, decision: "rejected" })}
                >
                  Reject
                </button>
              </div>
            )}
          </div>
        ))}
      </section>
    </div>
  );
}
