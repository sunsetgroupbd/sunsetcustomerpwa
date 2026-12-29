// TypeScript interfaces for Sunset Customer Application Platform

export type UserRole = 'customer' | 'cr' | 'sales' | 'admin' | 'subadmin' | 'accounts';

export type ApplicationStatus =
  | 'draft'
  | 'submitted'
  | 'pending_accounts_verification'
  | 'payment_correction_required'
  | 'under_review'
  | 'action_required'
  | 'correction_required'
  | 'documents_required'
  | 'approved'
  | 'rejected'
  | 'returned'
  | 'on_hold'
  | 'cancelled';

export type Phase2Status =
  | 'draft'
  | 'submitted'
  | 'under_review'
  | 'correction_required'
  | 'approved'
  | 'rejected';

export type DocumentType =
  | 'applicant_photo'
  | 'applicant_photo_copies'
  | 'nid_front'
  | 'nid_back'
  | 'passport'
  | 'tin_certificate'
  | 'nominee_photo'
  | 'nominee_nid'
  | 'nominee_nid_back'
  | 'payment_proof'
  | 'money_receipt'
  | 'bank_statement'
  | 'other';

export type DocumentVerificationStatus = 'pending' | 'verified' | 'rejected';

export interface User {
  id: string;
  phone_number: string;
  email: string | null;
  full_name: string;
  role: UserRole;
  is_active: boolean;
  is_verified: boolean;
  business_id: string | null;
  employee_id?: string | null;
  customer_id_number?: string | null;
  designation?: string | null;
  custom_role_name?: string | null;
  username?: string | null;
  avatar_url?: string | null;
  profile_photo_url?: string | null;
  created_at: string;
  updated_at: string;
}

export interface CustomerProfileData {
  id: number | string;
  full_name: string;
  mobile: string;
  email: string | null;
  customer_id_number?: string | null;
  avatar_url?: string | null;
  role: UserRole;
  is_active: boolean;
  is_verified: boolean;
  created_at: string;
  profile?: {
    preferred_language?: string;
    address?: string | null;
    district?: string | null;
    division?: string | null;
    post_code?: string | null;
    date_of_birth?: string | null;
    gender?: string | null;
    emergency_contact?: string | null;
  } | null;
}

export interface Business {
  id: string;
  code: string;
  name: string;
  slug: string;
  description: string | null;
  logo_url: string | null;
  is_active: boolean;
}

export interface ApplicantInfo {
  id?: string;
  ownership_id?: string | null;
  customer_id_number?: string | null;
  application_date?: string | null;
  full_name_en: string;
  full_name_bn?: string | null;
  father_name: string;
  mother_name: string;
  spouse_name?: string | null;
  present_address: string;
  permanent_address: string;
  mobile_number: string;
  phone_number?: string | null;
  date_of_birth: string;
  nationality: string;
  religion?: string | null;
  nid_or_passport: string;
  nid_number?: string | null;
  passport_number?: string | null;
  tin_number?: string | null;
  personal_email?: string | null;
  company_name?: string | null;
  office_address?: string | null;
  designation?: string | null;
  profession?: string | null;
  occupation?: string | null;
  cell_number?: string | null;
  office_phone?: string | null;
}

export interface Nominee {
  id?: string;
  nominee_order?: number;
  full_name: string;
  name?: string;
  relation: string;
  relationship?: string;
  father_or_husband_name: string;
  nid_or_passport: string;
  cell_number: string;
  date_of_birth?: string | null;
  photograph_url?: string | null;
}

export interface BankDetail {
  id?: string;
  account_name: string;
  account_number: string;
  bank_name: string;
  branch_name?: string;
  branch?: string;
  routing_number?: string | null;
}

export interface OwnershipDetail {
  id?: string;
  package_type: 'Bronze' | 'Silver' | 'Gold' | 'Platinum' | string;
  package?: string;
  number_of_ownership: number;
  number_of_shares?: number;
  price_per_ownership?: number;
  discount_amount?: number;
  total_price: number;
  amount_in_words?: string | null;
}

export type ScheduleRowType = 'installment' | 'rest_due';

export interface PaymentDetail {
  id?: string;
  token_money?: number;
  booking_money: number;
  booking_date?: string | null;
  booking_installment_count?: number;
  booking_installment_amount?: number;
  booking_schedule?: Array<{ installment_no: number; date: string; amount: number; row_type?: ScheduleRowType }>;
  installment_schedule?: Array<{ installment_no: number; date: string; amount: number; row_type?: ScheduleRowType }>;
  installment_type?: 'monthly' | 'quarterly' | 'half_yearly' | 'yearly' | string;
  number_of_installments: number;
  installment_amount: number;
  installment_start_date?: string | null;
  dues_amount?: number;
  payment_type?: string;
  payment_mode?: string;
  cheque_number?: string | null;
  bank_name?: string | null;
}

export interface PaymentTransaction {
  id: number;
  receipt_number?: string | null;
  application_id: number;
  application_number?: string | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  project_name?: string | null;
  /** Due date (ISO) of the booking-EMI / installment row this payment is for. */
  schedule_due_date?: string | null;
  recorded_by_id?: number | null;
  recorded_by_name?: string | null;
  verified_by_id?: number | null;
  verified_by_name?: string | null;
  category: 'booking_money' | 'down_payment' | 'installment' | 'one_time_full' | 'other' | string;
  installment_number?: number | null;
  amount: number;
  scheduled_amount?: number | null;
  carried_due?: number | null;
  outstanding_after?: number | null;
  payment_method: string;
  bank_name?: string | null;
  branch_name?: string | null;
  transaction_reference?: string | null;
  company_bank_account?: string | null;
  payment_date: string;
  receipt_document_id?: number | null;
  receipt_url?: string | null;
  receipt_filename?: string | null;
  receipts?: Array<{ id: number; url: string; file_name: string }>;
  verification_status: 'pending_verification' | 'verified' | 'rejected' | string;
  accounts_verified_at?: string | null;
  rejection_reason?: string | null;
  notes?: string | null;
  created_at: string;
}

export interface PaymentScheduleRowSummary {
  schedule_type: 'booking_money' | 'installment' | string;
  installment_no: number;
  date?: string | null;
  row_type?: ScheduleRowType;
  is_rest_due?: boolean;
  planned_amount: number;
  verified_paid: number;
  pending_amount: number;
  carried_due: number;
  due_amount: number;
  status: 'pending' | 'partial' | 'paid' | string;
}

export interface PaymentLedgerSummary {
  total_price: number;
  total_paid: number;
  total_pending_verification: number;
  total_due: number;
  paid_percentage: number;
  payment_status: string;
  total_installments_count?: number | null;
  cleared_installments_count: number;
  transactions: PaymentTransaction[];
  schedule_breakdown?: PaymentScheduleRowSummary[];
  booking_money_total: number;
  booking_money_verified: number;
  booking_money_pending: number;
  booking_money_due: number;
  booking_money_required: boolean;
  booking_money_complete: boolean;
}

export interface PaymentAuditRecord {
  id: number;
  application_id: number;
  application_number: string;
  customer_name: string | null;
  customer_phone: string | null;
  customer_id_number: string | null;
  business_code: string | null;
  business_name: string | null;
  category: string;
  schedule_type: 'booking_money' | 'installment' | null;
  row_type?: ScheduleRowType | null;
  is_rest_due?: boolean;
  installment_number: number | null;
  scheduled_amount: number | null;
  paid_amount: number;
  carried_due: number | null;
  outstanding_after: number | null;
  payment_date: string | null;
  payment_method: string;
  status: 'pending_verification' | 'verified' | 'rejected' | string;
  recorded_by_name: string | null;
  verified_by_name: string | null;
  created_at: string | null;
  reviewed_at: string | null;
  transaction_reference: string | null;
  bank_name: string | null;
  branch_name: string | null;
  company_bank_account: string | null;
  notes: string | null;
  rejection_reason: string | null;
  receipt_count: number;
}

export interface ApplicationDocument {
  id: string;
  application_id: string;
  document_type: DocumentType;
  file_name: string;
  file_path: string;
  file_size: number;
  mime_type: string;
  verification_status: DocumentVerificationStatus;
  rejection_reason?: string | null;
  created_at: string;
}

export interface ApplicationRemark {
  id: string;
  application_id: string;
  author_id: string;
  author_name?: string;
  remark_text: string;
  is_internal: boolean;
  created_at: string;
}

export interface ApplicationApprovalItem {
  id: number;
  application_id: number;
  approved_by_id: number;
  role: string;
  custom_role_name?: string | null;
  approver_name: string;
  notes?: string | null;
  created_at: string;
}

export interface ApprovalProgressInfo {
  is_approved: boolean;
  is_fully_approved?: boolean;
  approved_by_superadmin?: boolean;
  accounts_cleared?: boolean;
  accounts_verified_at?: string | null;
  accounts_verified_by_name?: string | null;
  total_approvals: number;
  subadmin_approvals_count: number;
  required_subadmins: number;
  active_subadmin_count: number;
  can_user_approve?: boolean;
  has_user_approved?: boolean;
  status_label?: string;
  approvals: ApplicationApprovalItem[];
}

export interface Application {
  id: string;
  reference_number: string;
  customer_id: string;
  customer_id_number?: string | null;
  customer?: any;
  business_id: string;
  business?: Business;
  assigned_cr_id?: string | null;
  assigned_cr_name?: string | null;
  assigned_cr_employee_id?: string | null;
  status: ApplicationStatus;
  payment_status?: string | null;
  submission_date?: string | null;
  submitted_at?: string | null;
  accounts_verified_by_id?: number | null;
  accounts_verified_by_name?: string | null;
  accounts_verified_at?: string | null;
  accounts_rejection_reason?: string | null;
  is_archived?: boolean;
  archived_at?: string | null;
  archived_by_id?: number | null;
  archived_by_name?: string | null;
  archived_reason?: string | null;
  application_date?: string | null;
  current_step: number;
  is_submitted: boolean;
  is_edit_unlocked?: boolean;
  declaration_accepted?: boolean;
  application_number?: string;
  division_name?: string | null;
  division_name_custom?: string | null;
  division_display?: string | null;
  phase2_status?: Phase2Status;
  phase2_submitted_at?: string | null;
  phase2_reviewed_at?: string | null;
  phase2_reviewed_by_id?: number | null;
  phase2_reviewed_by_name?: string | null;
  phase2_rejection_reason?: string | null;
  sales_agent_id?: string | null;
  sales_agent_name?: string | null;
  sales_agent_employee_id?: string | null;
  lead_source?: string | null;
  dealing_officer_name?: string | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  business_code?: string | null;
  business_name?: string | null;
  rejection_reason?: string | null;
  correction_requested?: string | null;
  applicant_info?: ApplicantInfo | null;
  nominees: Nominee[];
  bank_detail?: BankDetail | null;
  ownership_detail?: OwnershipDetail | null;
  payment_detail?: PaymentDetail | null;
  documents: ApplicationDocument[];
  remarks: ApplicationRemark[];
  approvals?: ApplicationApprovalItem[];
  approval_progress?: ApprovalProgressInfo;
  created_at: string;
  updated_at: string;
}

export interface PackageSoldStat {
  package_name: string;
  shares_sold: number;
  direct_shares_sold?: number;
  combo_shares_sold?: number;
  shares_pending: number;
  direct_shares_pending?: number;
  combo_shares_pending?: number;
}

export interface ProjectShareInventory {
  business_id: string | number;
  business_name: string;
  business_code: string;
  shares_sold: number;
  direct_shares_sold?: number;
  combo_shares_sold?: number;
  shares_pending: number;
  direct_shares_pending?: number;
  combo_shares_pending?: number;
  is_combo_engine?: boolean;
  is_combo_only?: boolean;
  packages: PackageSoldStat[];
}

export interface ShareInventorySummary {
  total_shares_sold: number;
  total_shares_pending: number;
  total_direct_sold?: number;
  total_combo_sold?: number;
  projects: ProjectShareInventory[];
}

export interface DashboardStats {
  total_applications: number;
  total_customers: number;
  total_registered_users?: number;
  pending_applications: number;
  approved_applications: number;
  rejected_applications: number;
  returned_applications: number;
  on_hold_applications?: number;
  cancelled_applications?: number;
  business_distribution: {
    business_id: string;
    business_name: string;
    business_code: string;
    count: number;
  }[];
  share_inventory?: ShareInventorySummary;
  recent_applications: {
    id: string;
    reference_number: string;
    applicant_name: string;
    business_name: string;
    status: ApplicationStatus;
    submission_date: string | null;
    created_at: string;
  }[];
}

export interface ApplicationTrackStatus {
  id: number;
  application_number: string;
  business_id: number;
  business_name: string;
  business_code: string;
  status: ApplicationStatus;
  submission_date: string | null;
  applicant_name: string | null;
  customer_phone_masked: string | null;
  created_at: string;
  updated_at: string;
  status_history: {
    id: number;
    previous_status: string | null;
    new_status: string;
    changed_by_id: number;
    reason: string | null;
    created_at: string;
  }[];
}

export interface PackagePricing {
  id: string;
  business_id: string;
  package_type: string;
  base_price: number;
  description?: string | null;
  is_active: boolean;
}

export interface TermsAndConditions {
  id: string;
  business_id: string;
  version: string;
  content: string;
  is_active: boolean;
}

export interface AuthTokens {
  access_token: string;
  refresh_token: string;
  token_type: string;
}

export interface AuthResponse {
  tokens: AuthTokens;
  user: User;
}

export interface ApiResponse<T = any> {
  success: boolean;
  message?: string;
  data: T;
  meta?: {
    page?: number;
    limit?: number;
    total?: number;
    pages?: number;
  };
}

export interface ApplicationEditRequest {
  id: number;
  application_id: number;
  application_number?: string;
  applicant_name?: string;
  applicant_phone?: string;
  application_status?: string;
  requested_by_id?: number;
  requester_name?: string;
  requester_role: 'cr' | 'customer' | string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewed_by_name?: string;
  admin_notes?: string;
  created_at: string;
  reviewed_at?: string;
}

/** One step in an edit request's history; changes are [label, old, new]. */
export interface EditRequestHistoryEvent {
  type: 'requested' | 'approved' | 'rejected' | 'edited' | 'phase2_edited' | 'resubmitted' | string;
  at: string | null;
  by_name: string | null;
  by_role: string | null;
  note: string | null;
  changes: Array<[string, string, string]>;
}

export interface InAppNotification {
  id: number;
  user_id?: number | null;
  role?: string | null;
  title: string;
  message: string;
  type: string;
  link_url?: string | null;
  application_id?: number | null;
  is_read: boolean;
  created_at: string;
}

export interface NotificationListResponse {
  items: InAppNotification[];
  total: number;
  unread_count: number;
}

export interface IncomingLeadItem {
  id: number;
  external_lead_id?: string | null;
  event_type?: string | null;
  name: string;
  phone: string;
  email?: string | null;
  status_raw?: string | null;
  source?: string | null;
  lead_date?: string | null;
  last_called_at?: string | null;
  total_calls_count: number;
  notes?: string | null;
  owner_info?: {
    id?: any;
    name?: string;
    email?: string;
    phone?: string;
    employee_id?: string;
    designation?: string;
  } | null;
  onboarded_by_info?: {
    id?: any;
    name?: string;
    email?: string;
    phone?: string;
    employee_id?: string;
  } | null;
  external_onboarded_at?: string | null;
  call_history?: Array<{
    to_status?: string;
    called_at?: string;
    caller_name?: string;
    notes?: string;
  }> | null;
  activation_status: 'pending' | 'activated' | 'rejected' | string;
  activated_by_id?: number | null;
  activated_by_name?: string | null;
  activated_at?: string | null;
  customer_user_id?: number | null;
  customer_id_number?: string | null;
  application_id?: number | null;
  application_status?: ApplicationStatus | null;
  created_at: string;
  updated_at: string;
}

export interface IncomingLeadListResponse {
  items: IncomingLeadItem[];
  total: number;
}

export interface ActivateLeadPayload {
  lead_id: number;
  business_id?: number | null;
  temp_password?: string;
  send_sms?: boolean;
  custom_notes?: string;
}

export interface ActivateLeadResponse {
  success: boolean;
  message: string;
  lead_id: number;
  customer_id: number;
  customer_name: string;
  phone_number: string;
  temp_password: string;
  application_id: number;
  reference_number: string;
  sms_sent: boolean;
}

export interface LegacyEntryAccess {
  cr_enabled: boolean;
  role: UserRole | string;
  can_access: boolean;
}

export interface LegacyScheduleRowInput {
  date: string;
  amount: number;
  row_type: 'installment' | 'rest_due';
}

export interface LegacyEntryPayload {
  full_name: string;
  full_name_bn?: string | null;
  mobile: string;
  email?: string | null;
  customer_id_number?: string | null;
  ref_id?: string | null;
  business_code?: string | null;
  division_name?: string | null;
  division_name_custom?: string | null;
  package_type?: string | null;
  number_of_ownership?: number;
  total_price: number;
  price_per_ownership?: number | null;
  discount_amount?: number;
  application_date?: string | null;
  application_status?: string | null;
  phase2_status?: string | null;
  lead_source?: string | null;
  dealing_officer_name?: string | null;
  remarks?: string | null;
  father_name?: string | null;
  mother_name?: string | null;
  spouse_name?: string | null;
  date_of_birth?: string | null;
  nationality?: string | null;
  religion?: string | null;
  nid_number?: string | null;
  passport_number?: string | null;
  tin_number?: string | null;
  present_address?: string | null;
  permanent_address?: string | null;
  phone_number?: string | null;
  cell_number?: string | null;
  company_name?: string | null;
  designation?: string | null;
  profession?: string | null;
  occupation?: string | null;
  office_address?: string | null;
  bank_name?: string | null;
  branch?: string | null;
  account_name?: string | null;
  account_number?: string | null;
  token_money?: number;
  booking_money?: number;
  booking_date?: string | null;
  booking_installment_count?: number;
  booking_installment_amount?: number | null;
  booking_rest_due_date?: string | null;
  installment_type?: string | null;
  number_of_installments?: number;
  installment_amount?: number | null;
  installment_start_date?: string | null;
  installment_rest_due_date?: string | null;
  booking_schedule?: LegacyScheduleRowInput[] | null;
  installment_schedule?: LegacyScheduleRowInput[] | null;
  already_paid_amount?: number | null;
  dues_amount?: number | null;
  nominee_name?: string | null;
  nominee_relationship?: string | null;
  nominee_father_or_husband_name?: string | null;
  nominee_mobile?: string | null;
  nominee_nid?: string | null;
  nominee_date_of_birth?: string | null;
  confirm_warnings?: boolean;
}

export interface LegacyEntryResult {
  application_id: number;
  application_number: string;
  status: string;
  customer_name: string | null;
}

export interface LegacyEntryDraft {
  id: number;
  owner_id: number;
  owner_name?: string | null;
  data: Partial<Record<string, string>>;
  created_at: string;
  updated_at?: string | null;
}

export interface CustomerProjectSummary {
  id: number;
  application_number: string;
  business_code?: string | null;
  business_name?: string | null;
  package?: string | null;
  status: ApplicationStatus;
  application_date?: string | null;
}

export interface NewProjectApplicationResult {
  application: Application;
  resumed: boolean;
}


// Customer portal: official money receipts of payments approved by Accounts.
export interface CustomerReceipt {
  key: string;
  transaction_id: number;
  receipt_number: string | null;
  application_id: number;
  application_number: string | null;
  project_name: string | null;
  category: string;
  installment_number: number | null;
  amount: number | null;
  payment_date: string | null;
  payment_method: string | null;
  verified_at: string | null;
}

export interface CustomerReceiptsData {
  receipts: CustomerReceipt[];
  pending_count: number;
}

// Admin: CR performance report.
export interface CrReportParams {
  date_from?: string;
  date_to?: string;
  date_basis?: 'entry' | 'application';
  business_id?: number | string;
}

export interface CrReportRow {
  cr_id: number;
  cr_name: string;
  employee_id: string | null;
  is_active: boolean;
  total: number;
  new_entries: number;
  previous_entries: number;
  approved: number;
  in_progress: number;
  closed: number;
  drafts: number;
  sale_value: number;
  collected: number;
  last_entry_at: string | null;
  /** Average form fields filled per application (drafts excluded); null with no applications. */
  avg_fields_filled: number | null;
}

export interface CrReportData {
  date_from: string | null;
  date_to: string | null;
  date_basis: 'entry' | 'application';
  /** Number of form fields counted per application. */
  field_total: number;
  totals: Omit<CrReportRow, 'cr_id' | 'cr_name' | 'employee_id' | 'is_active' | 'last_entry_at'> & { active_crs: number };
  rows: CrReportRow[];
}

export interface CrMyStats {
  total: number;
  approved: number;
  in_review: number;
}

export interface CrReportApplication {
  id: number;
  application_number: string;
  customer_name: string | null;
  project_name: string | null;
  status: string;
  entry_type: 'new' | 'previous';
  entered_at: string | null;
  application_date: string | null;
  package: string | null;
  total_price: number | null;
  fields_filled: number;
  fields_total: number;
  missing_fields: string[];
}

// Official money receipt for one verified payment.
export interface MoneyReceiptData {
  receipt_number: string;
  issued_at: string | null;
  is_previous_record: boolean;
  company_name: string;
  project_name: string | null;
  project_code: string | null;
  application_id: number;
  application_number: string;
  customer_name: string | null;
  customer_id_number: string | null;
  customer_phone: string | null;
  package: string | null;
  number_of_ownership: number | null;
  transaction_id: number;
  category: string;
  installment_number: number | null;
  amount: number;
  payment_date: string | null;
  payment_method: string | null;
  bank_name: string | null;
  branch_name: string | null;
  transaction_reference: string | null;
  verified_by_name: string | null;
  total_price: number | null;
  paid_to_date: number;
  balance: number | null;
}

// ---------------------------------------------------------------- share transfers

export type TransferStatus = 'pending_subadmin' | 'pending_accounts' | 'completed' | 'rejected' | 'cancelled';

/** Buyer details entered by CR. Dates are ISO (yyyy-mm-dd). */
export interface TransferBuyer {
  full_name_en: string;
  full_name_bn?: string | null;
  father_name: string;
  mother_name: string;
  spouse_name?: string | null;
  mobile: string;
  email?: string | null;
  date_of_birth: string;
  nationality: string;
  religion?: string | null;
  nid_number?: string | null;
  passport_number?: string | null;
  tin_number?: string | null;
  profession?: string | null;
  present_address: string;
  permanent_address: string;
  nominee_name: string;
  nominee_relationship: string;
  nominee_mobile: string;
  nominee_father_or_husband_name?: string | null;
  nominee_nid?: string | null;
  nominee_date_of_birth?: string | null;
}

export interface OwnershipTransfer {
  id: number;
  application_id: number;
  application_number: string | null;
  project_name: string | null;
  package: string | null;
  number_of_ownership: number | null;
  total_price: number | null;
  paid_amount: number;
  due_amount: number | null;
  status: TransferStatus;
  reason: string | null;
  transfer_date: string | null;
  transfer_fee: number;
  buyer: TransferBuyer;
  buyer_existing_account: { name: string | null; customer_id_number: string | null } | null;
  seller: { name: string | null; mobile: string | null; customer_id_number: string | null };
  /** Units that moved with a completed transfer. */
  unit_codes?: string[];
  /** Partial transfer: only these units move, to a new Custom application. */
  is_partial?: boolean;
  selected_units?: string[] | null;
  split?: TransferSplit | null;
  split_application_id?: number | null;
  split_application_number?: string | null;
  requested_by_id: number | null;
  requested_by_name: string | null;
  created_at: string | null;
  subadmin_reviewed_by_name: string | null;
  subadmin_reviewed_at: string | null;
  subadmin_notes: string | null;
  accounts_reviewed_by_name: string | null;
  accounts_reviewed_at: string | null;
  accounts_notes: string | null;
  fee_payment_method: string | null;
  fee_reference: string | null;
  completed_at: string | null;
}

export interface TransferReviewInput {
  action: 'approve' | 'reject';
  notes?: string;
  fee_payment_method?: string;
  fee_reference?: string;
}

// ---------------------------------------------------------------- accounts payment register

export type PaymentRegisterStatus = 'pending_verification' | 'verified' | 'rejected';

export interface PaymentRegisterParams {
  status: PaymentRegisterStatus;
  search?: string;
  business_id?: string;
  date_from?: string;
  date_to?: string;
  limit?: number;
}

export interface PaymentRegisterData {
  items: PaymentTransaction[];
  total_count: number;
  total_amount: number;
  by_method: Array<{ method: string; amount: number }>;
  /** Rows returned (the latest ones when total_count is larger). */
  shown: number;
}

export type DeedRequestStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled';

export interface DeedRequestItem {
  id: number;
  status: DeedRequestStatus;
  customer_name: string;
  customer_phone: string;
  customer_id_number: string | null;
  application_id: number | null;
  application_number: string | null;
  project_name: string | null;
  requested_by: { name: string | null; phone: string | null; email: string | null };
  requested_at: string | null;
  note: string | null;
  received_count: number;
  cr_note: string | null;
  handled_by_name: string | null;
  handled_at: string | null;
  created_at: string | null;
}

export interface DeedRequestList {
  items: DeedRequestItem[];
  counts: Record<DeedRequestStatus, number>;
}

/** What a partial (unit) transfer moves: price and paid money split by unit value. */
export interface TransferSplit {
  unit_count: number;
  total_units: number;
  projects: Record<string, number>;
  ratio: number;
  buyer_value: number;
  buyer_paid: number;
  buyer_due: number;
  seller_value: number;
  seller_paid: number;
  seller_due: number;
  new_application_number?: string;
  /** Set when an open request can no longer be applied as is. */
  problem?: string;
}

export interface ShareUnitProject {
  project_code: string;
  project_name: string | null;
  package: string | null;
  count: number;
  value_per_unit: number | null;
  value_total?: number | null;
  unit_codes: string[];
  transferred_in: number;
}

export interface ApplicationShareUnits {
  application_id: number;
  status: string;
  total_units: number;
  is_combo: boolean;
  is_split?: boolean;
  projects: ShareUnitProject[];
}
