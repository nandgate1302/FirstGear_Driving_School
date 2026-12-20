/**
 * Realistic, idempotent sample data seed for FirstGear Driving School (Pune).
 * Safe to run multiple times — checks existing rows by email / invoice_number / unique keys.
 * Does NOT delete any existing records.
 *
 * All newly created sample accounts use password: password123
 */
import bcrypt from "bcryptjs";
import { supabase } from "../config/supabase.js";
import { calculateGstInvoice, computeLicenceDates } from "../utils/businessRules.js";

const SAMPLE_PASSWORD = "password123";
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;

function atIst(hour, minute = 0, dayOffset = 0) {
  const istOffsetMs = 5.5 * 60 * MIN;
  const nowIst = new Date(Date.now() + istOffsetMs);
  const utcMs = Date.UTC(
    nowIst.getUTCFullYear(),
    nowIst.getUTCMonth(),
    nowIst.getUTCDate() + dayOffset,
    hour,
    minute
  );
  return new Date(utcMs - istOffsetMs).toISOString();
}

function dateOffsetIso(days) {
  const istOffsetMs = 5.5 * 60 * MIN;
  const d = new Date(Date.now() + istOffsetMs + days * DAY);
  return d.toISOString().slice(0, 10);
}

async function ensureUser({ email, phone, full_name, role, gender, passwordHash }) {
  const normEmail = email.trim().toLowerCase();
  const { data: existing } = await supabase
    .from("users")
    .select("id, email, full_name, role")
    .ilike("email", normEmail)
    .maybeSingle();

  if (existing) return existing;

  const { data, error } = await supabase
    .from("users")
    .insert({
      email: normEmail,
      phone,
      full_name,
      role,
      gender,
      password_hash: passwordHash,
      is_active: true,
    })
    .select("id, email, full_name, role")
    .single();

  if (error) throw new Error(`Failed to create user ${normEmail}: ${error.message}`);
  return data;
}

async function ensureInstructor(userId, fields) {
  const { data: existing } = await supabase
    .from("instructors")
    .select("id, shift")
    .eq("user_id", userId)
    .maybeSingle();
  if (existing) return existing;

  const { data, error } = await supabase
    .from("instructors")
    .insert({ user_id: userId, ...fields })
    .select("id, shift")
    .single();
  if (error) throw new Error(`Failed to create instructor for ${userId}: ${error.message}`);
  return data;
}

async function ensureLearner(userId, fields) {
  const { data: existing } = await supabase
    .from("learners")
    .select("id")
    .eq("user_id", userId)
    .maybeSingle();
  if (existing) return existing;

  const { data, error } = await supabase
    .from("learners")
    .insert({ user_id: userId, ...fields })
    .select("id")
    .single();
  if (error) throw new Error(`Failed to create learner for ${userId}: ${error.message}`);
  return data;
}

async function ensureEnrollment(learnerId, courseId, fields) {
  const { data: existing } = await supabase
    .from("enrollments")
    .select("id")
    .eq("learner_id", learnerId)
    .eq("course_id", courseId)
    .maybeSingle();
  if (existing) return existing;

  const { data, error } = await supabase
    .from("enrollments")
    .insert({ learner_id: learnerId, course_id: courseId, ...fields })
    .select("id")
    .single();
  if (error) throw new Error(`Failed to create enrollment: ${error.message}`);
  return data;
}

async function ensureInvoiceAndPayment({
  invoiceNumber,
  learnerId,
  enrollmentId,
  course,
  amountPaid,
  method,
  referenceNo,
  dueDate,
  receivedByUserId,
}) {
  const { data: existing } = await supabase
    .from("invoices")
    .select("id")
    .eq("invoice_number", invoiceNumber)
    .maybeSingle();
  if (existing) return existing;

  const totals = calculateGstInvoice(course.school_fee, course.govt_rto_fee);
  const clampedPaid = Math.min(amountPaid, totals.total_amount);
  const balance = Math.max(0, Number((totals.total_amount - clampedPaid).toFixed(2)));
  const status = balance <= 0.01 ? "PAID" : clampedPaid > 0 ? "PARTIAL" : "UNPAID";

  const { data: inv, error } = await supabase
    .from("invoices")
    .insert({
      invoice_number: invoiceNumber,
      learner_id: learnerId,
      enrollment_id: enrollmentId,
      ...totals,
      amount_paid: clampedPaid,
      balance_due: balance,
      status,
      due_date: dueDate,
    })
    .select("id")
    .single();

  if (error) throw new Error(`Failed to create invoice ${invoiceNumber}: ${error.message}`);

  if (clampedPaid > 0) {
    const { error: payErr } = await supabase.from("payments").insert({
      invoice_id: inv.id,
      amount: clampedPaid,
      method,
      reference_no: referenceNo,
      received_by_user_id: receivedByUserId,
    });
    if (payErr) console.warn(`  Payment skip (${referenceNo}):`, payErr.message);
  }
  return inv;
}

async function ensureLesson(spec) {
  const { progress, ...lesson } = spec;
  const { data: existing } = await supabase
    .from("lessons")
    .select("id")
    .eq("learner_id", lesson.learner_id)
    .eq("instructor_id", lesson.instructor_id)
    .eq("start_time", lesson.start_time)
    .maybeSingle();

  if (existing) return existing;

  const { data: inserted, error } = await supabase
    .from("lessons")
    .insert(lesson)
    .select("id")
    .single();

  if (error) {
    console.warn(`  Lesson skipped (${lesson.start_time}): ${error.message}`);
    return null;
  }

  if (progress) {
    const { error: progErr } = await supabase.from("lesson_progress").insert({
      lesson_id: inserted.id,
      learner_id: lesson.learner_id,
      instructor_id: lesson.instructor_id,
      ...progress,
    });
    if (progErr) console.warn(`  Progress skipped: ${progErr.message}`);
  }
  return inserted;
}

async function run() {
  console.log("Seeding realistic FirstGear Driving School (Pune) sample data...");
  const passwordHash = await bcrypt.hash(SAMPLE_PASSWORD, 10);

  // 1. Rename CAR_LICENCE display name to Car + Bike Complete Package (preserves enum code)
  const { error: renameErr } = await supabase
    .from("courses")
    .update({
      name: "Car + Bike Complete Package",
      description:
        "Everything in Car Learner plus bike riding training, RTO licence forms, driving test booking, and school vehicle on test day (₹10,500 total base before GST on school fee).",
    })
    .eq("code", "CAR_LICENCE");
  if (renameErr) console.warn("  Course rename warning:", renameErr.message);
  else console.log("  Updated course CAR_LICENCE -> Car + Bike Complete Package.");

  // 2. Fetch courses, vehicles, and an admin user to stamp received_by
  const [{ data: courses }, { data: vehicles }, { data: admins }] = await Promise.all([
    supabase
      .from("courses")
      .select("id, code, name, school_fee, govt_rto_fee, total_lessons, lesson_duration_mins"),
    supabase.from("vehicles").select("id, code, vehicle_kind, status").order("code"),
    supabase.from("users").select("id, email").eq("role", "ADMIN").limit(1),
  ]);

  if (!courses?.length || !vehicles?.length) {
    throw new Error("Courses or vehicles table is empty. Run database/seed.sql first.");
  }

  const courseByCode = Object.fromEntries(courses.map((c) => [c.code, c]));
  const vehicleByCode = Object.fromEntries(vehicles.map((v) => [v.code, v]));
  const adminUserId = admins?.[0]?.id || null;

  // 3. Realistic Active Instructors (covers MORNING, EVENING, FULL_DAY & Woman instructors)
  const kavitaUser = await ensureUser({
    email: "kavita.desai@firstgear.in",
    phone: "+919823110101",
    full_name: "Kavita Desai",
    role: "INSTRUCTOR",
    gender: "FEMALE",
    passwordHash,
  });
  const kavitaInst = await ensureInstructor(kavitaUser.id, {
    staff_kind: "INSTRUCTOR",
    shift: "MORNING",
    can_teach_car: true,
    can_teach_scooter: true,
    hourly_rate: 320,
    is_on_leave: false,
  });

  const arjunUser = await ensureUser({
    email: "arjun.shinde@firstgear.in",
    phone: "+919823110102",
    full_name: "Arjun Shinde",
    role: "INSTRUCTOR",
    gender: "MALE",
    passwordHash,
  });
  const arjunInst = await ensureInstructor(arjunUser.id, {
    staff_kind: "INSTRUCTOR",
    shift: "FULL_DAY",
    can_teach_car: true,
    can_teach_scooter: true,
    hourly_rate: 300,
    is_on_leave: false,
  });

  const pradeepUser = await ensureUser({
    email: "pradeep.nair@firstgear.in",
    phone: "+919823110103",
    full_name: "Pradeep Nair",
    role: "INSTRUCTOR",
    gender: "MALE",
    passwordHash,
  });
  const pradeepInst = await ensureInstructor(pradeepUser.id, {
    staff_kind: "INSTRUCTOR",
    shift: "EVENING",
    can_teach_car: true,
    can_teach_scooter: false,
    hourly_rate: 310,
    is_on_leave: false,
  });

  // 4. Realistic Office Staff Member
  const nehaUser = await ensureUser({
    email: "neha.kadam@firstgear.in",
    phone: "+919823110110",
    full_name: "Neha Kadam",
    role: "STAFF",
    gender: "FEMALE",
    passwordHash,
  });
  await ensureInstructor(nehaUser.id, {
    staff_kind: "OFFICE",
    shift: "FULL_DAY",
    can_teach_car: false,
    can_teach_scooter: false,
    hourly_rate: 250,
    is_on_leave: false,
  });

  console.log("  Ensured realistic instructors & staff.");

  // Pick available vehicles cleanly
  const car02 = vehicleByCode["CAR-02"];
  const car03 = vehicleByCode["CAR-03"];
  const car04 = vehicleByCode["CAR-04"];
  const car05 = vehicleByCode["CAR-05"];
  const car08 = vehicleByCode["CAR-08"];
  const scoot02 = vehicleByCode["SCOOT-02"];
  const scoot03 = vehicleByCode["SCOOT-03"];

  // 5. Realistic Learners (diverse courses, genders, payment states, KYC states)
  const learnerSpecs = [
    {
      email: "aarav.kulkarni@example.in",
      phone: "+919850220001",
      full_name: "Aarav Kulkarni",
      gender: "MALE",
      learner: {
        date_of_birth: "2002-05-14",
        address: "Paud Road, Kothrud, Pune",
        pickup_address: "Ideal Colony Metro Gate 1, Kothrud, Pune",
        needs_pickup: true,
        prefers_female_instructor: false,
        has_existing_ll: true,
        primary_vehicle_id: car02?.id || null,
        kyc_verified: true,
      },
      courseCode: "CAR_LICENCE",
      completed: 8,
      total: 20,
      invoiceNumber: "FG-2026-1001",
      paid: 12030, // Full (8500 + 18% GST 1530 + 2000 RTO = 12030)
      method: "UPI",
      dueDate: dateOffsetIso(10),
    },
    {
      email: "sneha.joshi@example.in",
      phone: "+919850220002",
      full_name: "Sneha Joshi",
      gender: "FEMALE",
      learner: {
        date_of_birth: "1999-11-22",
        address: "Baner Road, Pune",
        pickup_address: "D-Mart Junction, Baner, Pune",
        needs_pickup: true,
        prefers_female_instructor: true,
        has_existing_ll: true,
        primary_vehicle_id: car03?.id || null,
        kyc_verified: true,
      },
      courseCode: "CAR_LEARNER",
      completed: 4,
      total: 20,
      invoiceNumber: "FG-2026-1002",
      paid: 4425, // 50% partial of 8850
      method: "CARD",
      dueDate: dateOffsetIso(14),
    },
    {
      email: "vikram.chavan@example.in",
      phone: "+919850220003",
      full_name: "Vikram Chavan",
      gender: "MALE",
      learner: {
        date_of_birth: "2004-03-08",
        address: "Viman Nagar, Pune",
        pickup_address: "Phoenix Marketcity Gate 3, Viman Nagar, Pune",
        needs_pickup: false,
        prefers_female_instructor: false,
        has_existing_ll: true,
        primary_vehicle_id: scoot02?.id || null,
        kyc_verified: true,
      },
      courseCode: "TWO_WHEELER",
      completed: 6,
      total: 10,
      invoiceNumber: "FG-2026-1003",
      paid: 4130, // Full (3500 + 18% GST 630)
      method: "UPI",
      dueDate: dateOffsetIso(5),
    },
    {
      email: "ananya.deshpande@example.in",
      phone: "+919850220004",
      full_name: "Ananya Deshpande",
      gender: "FEMALE",
      learner: {
        date_of_birth: "2003-08-19",
        address: "Aundh, Pune",
        pickup_address: "Bremen Chowk, Aundh, Pune",
        needs_pickup: true,
        prefers_female_instructor: true,
        has_existing_ll: false,
        primary_vehicle_id: car04?.id || null,
        kyc_verified: false,
      },
      courseCode: "CAR_LICENCE",
      completed: 0,
      total: 20,
      invoiceNumber: "FG-2026-1004",
      paid: 0, // Unpaid (demonstrates mandatory payment gate)
      method: "UPI",
      dueDate: dateOffsetIso(7),
    },
    {
      email: "omkar.bhosale@example.in",
      phone: "+919850220005",
      full_name: "Omkar Bhosale",
      gender: "MALE",
      learner: {
        date_of_birth: "1996-01-30",
        address: "Wakad, Pune",
        pickup_address: "Bhumkar Chowk, Wakad, Pune",
        needs_pickup: false,
        prefers_female_instructor: false,
        has_existing_ll: true,
        primary_vehicle_id: car05?.id || null,
        kyc_verified: true,
      },
      courseCode: "REFRESHER",
      completed: 0,
      total: 1,
      invoiceNumber: "FG-2026-1005",
      paid: 826, // Full (700 + 18% GST 126)
      method: "CASH",
      dueDate: dateOffsetIso(3),
    },
    {
      email: "divya.sawant@example.in",
      phone: "+919850220006",
      full_name: "Divya Sawant",
      gender: "FEMALE",
      learner: {
        date_of_birth: "2001-07-04",
        address: "Hadapsar, Pune",
        pickup_address: "Magarpatta North Gate, Hadapsar, Pune",
        needs_pickup: true,
        prefers_female_instructor: true,
        has_existing_ll: false,
        primary_vehicle_id: car08?.id || null,
        kyc_verified: false,
      },
      courseCode: "CAR_LEARNER",
      completed: 2,
      total: 20,
      invoiceNumber: "FG-2026-1006",
      paid: 5310, // 60% partial of 8850 (overdue)
      method: "UPI",
      dueDate: dateOffsetIso(-5),
    },
  ];

  const seededLearners = {};
  for (const spec of learnerSpecs) {
    const user = await ensureUser({
      email: spec.email,
      phone: spec.phone,
      full_name: spec.full_name,
      role: "LEARNER",
      gender: spec.gender,
      passwordHash,
    });
    const learner = await ensureLearner(user.id, spec.learner);
    const course = courseByCode[spec.courseCode];
    const enrollment = await ensureEnrollment(learner.id, course.id, {
      status: "ACTIVE",
      total_lessons: spec.total,
      lessons_completed: spec.completed,
      lessons_remaining: spec.total - spec.completed,
      start_date: dateOffsetIso(-14),
    });
    await ensureInvoiceAndPayment({
      invoiceNumber: spec.invoiceNumber,
      learnerId: learner.id,
      enrollmentId: enrollment.id,
      course,
      amountPaid: spec.paid,
      method: spec.method,
      referenceNo: `UPI-${spec.invoiceNumber}`,
      dueDate: spec.dueDate,
      receivedByUserId: adminUserId,
    });
    seededLearners[spec.email] = { user, learner, enrollment, course };
  }
  console.log("  Ensured 6 realistic learners, enrollments, GST invoices & payments.");

  // 6. Realistic Enquiries with Gender (including CONVERTED learners for Staff Admissions)
  const enquirySpecs = [
    {
      email: "aarav.kulkarni@example.in",
      full_name: "Aarav Kulkarni",
      phone: "+919850220001",
      gender: "MALE",
      source: "WEBSITE",
      interested_course_id: courseByCode["CAR_LICENCE"].id,
      vehicle_kind: "CAR",
      has_existing_ll: true,
      preferred_time_slot: "Morning (7 AM – 10 AM)",
      pickup_address: "Ideal Colony Metro Gate 1, Kothrud, Pune",
      needs_pickup: true,
      prefers_female_instructor: false,
      wants_trial_first: false,
      status: "CONVERTED",
      converted_learner_id: seededLearners["aarav.kulkarni@example.in"].learner.id,
      notes: "Converted from website enquiry to Car + Bike Complete Package.",
    },
    {
      email: "sneha.joshi@example.in",
      full_name: "Sneha Joshi",
      phone: "+919850220002",
      gender: "FEMALE",
      source: "WHATSAPP",
      interested_course_id: courseByCode["CAR_LEARNER"].id,
      vehicle_kind: "CAR",
      has_existing_ll: true,
      preferred_time_slot: "Morning (8 AM – 11 AM)",
      pickup_address: "D-Mart Junction, Baner, Pune",
      needs_pickup: true,
      prefers_female_instructor: true,
      wants_trial_first: true,
      status: "CONVERTED",
      converted_learner_id: seededLearners["sneha.joshi@example.in"].learner.id,
      notes: "Converted after trial lesson; prefers morning woman instructor.",
    },
    {
      email: "kiran.patil@example.in",
      full_name: "Kiran Patil",
      phone: "+919850330001",
      gender: "FEMALE",
      source: "WEBSITE",
      interested_course_id: courseByCode["CAR_LICENCE"].id,
      vehicle_kind: "CAR",
      has_existing_ll: false,
      preferred_time_slot: "Evening (5 PM – 7 PM)",
      pickup_address: "Karve Nagar, Pune",
      needs_pickup: true,
      prefers_female_instructor: true,
      wants_trial_first: true,
      status: "NEW",
      notes: "Looking for Car + Bike combo starting next Monday.",
    },
    {
      email: "tanmay.more@example.in",
      full_name: "Tanmay More",
      phone: "+919850330002",
      gender: "MALE",
      source: "WALK_IN",
      interested_course_id: courseByCode["TWO_WHEELER"].id,
      vehicle_kind: "SCOOTER",
      has_existing_ll: false,
      preferred_time_slot: "Morning (6 AM – 8 AM)",
      needs_pickup: false,
      status: "TRIAL_BOOKED",
      notes: "College student at Fergusson College; wants early slot.",
    },
    {
      email: "pooja.gokhale@example.in",
      full_name: "Pooja Gokhale",
      phone: "+919850330003",
      gender: "FEMALE",
      source: "CALL",
      interested_course_id: courseByCode["REFRESHER"].id,
      vehicle_kind: "CAR",
      has_existing_ll: true,
      preferred_time_slot: "Afternoon (2 PM – 4 PM)",
      needs_pickup: false,
      status: "FOLLOW_UP",
      notes: "Already holds DL; wants highway & flyover confidence practice.",
    },
    {
      email: "sanket.mane@example.in",
      full_name: "Sanket Mane",
      phone: "+919850330004",
      gender: "MALE",
      source: "WHATSAPP",
      interested_course_id: courseByCode["CAR_LEARNER"].id,
      vehicle_kind: "CAR",
      has_existing_ll: false,
      preferred_time_slot: "Evening (6 PM – 8 PM)",
      needs_pickup: false,
      status: "TRIAL_DONE",
      notes: "Liked the dual-control Swift; deciding on fee installment plan.",
    },
  ];

  for (const enq of enquirySpecs) {
    const { data: existing } = await supabase
      .from("enquiries")
      .select("id")
      .ilike("email", enq.email)
      .maybeSingle();
    if (existing) continue;
    const { error } = await supabase.from("enquiries").insert({
      ...enq,
      assigned_staff_id: nehaUser.id,
    });
    if (error) console.warn(`  Enquiry skip (${enq.email}):`, error.message);
  }
  console.log("  Ensured 6 realistic enquiries (with gender & converted learners).");

  // 7. Realistic Lessons (past completed w/ skill scores + upcoming IST slots strictly inside shifts)
  const aarav = seededLearners["aarav.kulkarni@example.in"];
  const sneha = seededLearners["sneha.joshi@example.in"];
  const vikram = seededLearners["vikram.chavan@example.in"];
  const omkar = seededLearners["omkar.bhosale@example.in"];
  const divya = seededLearners["divya.sawant@example.in"];

  const lessonSpecs = [
    // Past COMPLETED lessons with detailed progress notes
    {
      enrollment_id: aarav.enrollment.id,
      learner_id: aarav.learner.id,
      instructor_id: arjunInst.id,
      vehicle_id: car02.id,
      lesson_kind: "REGULAR",
      status: "COMPLETED",
      start_time: atIst(9, 0, -3),
      end_time: atIst(9, 45, -3),
      duration_mins: 45,
      pickup_required: true,
      pickup_address: "Ideal Colony Metro Gate 1, Kothrud, Pune",
      progress: {
        steering_score: 4,
        clutch_control_score: 4,
        gear_shifting_score: 4,
        reverse_parking_score: 3,
        hill_start_score: 3,
        traffic_rules_score: 5,
        overall_rating: 4,
        skills_practised: ["Steering", "Clutch Control", "Gear Shifting", "Traffic Rules"],
        instructor_notes: "Very smooth lane discipline on Paud Road. Next session focus on parallel parking.",
        next_lesson_focus: "Parallel & reverse parking",
      },
    },
    {
      enrollment_id: sneha.enrollment.id,
      learner_id: sneha.learner.id,
      instructor_id: kavitaInst.id,
      vehicle_id: car03.id,
      lesson_kind: "REGULAR",
      status: "COMPLETED",
      start_time: atIst(8, 0, -2),
      end_time: atIst(8, 45, -2),
      duration_mins: 45,
      pickup_required: true,
      pickup_address: "D-Mart Junction, Baner, Pune",
      progress: {
        steering_score: 4,
        clutch_control_score: 3,
        gear_shifting_score: 3,
        reverse_parking_score: 2,
        hill_start_score: 2,
        traffic_rules_score: 4,
        overall_rating: 3,
        skills_practised: ["Steering", "Clutch Control", "Hill Start"],
        instructor_notes: "Gaining confidence in Baner morning traffic. Practice bite-point control on slopes.",
        next_lesson_focus: "Hill start without rollback",
      },
    },
    {
      enrollment_id: vikram.enrollment.id,
      learner_id: vikram.learner.id,
      instructor_id: arjunInst.id,
      vehicle_id: scoot02.id,
      lesson_kind: "REGULAR",
      status: "COMPLETED",
      start_time: atIst(16, 0, -1),
      end_time: atIst(16, 30, -1),
      duration_mins: 30,
      pickup_required: false,
      progress: {
        steering_score: 5,
        clutch_control_score: null,
        gear_shifting_score: null,
        reverse_parking_score: null,
        hill_start_score: 4,
        traffic_rules_score: 5,
        overall_rating: 5,
        skills_practised: ["Balance", "Figure-8 Track", "Traffic Rules"],
        instructor_notes: "Clean figure-8 loop without touching foot down. Ready for RTO test slot.",
        next_lesson_focus: "Final mock RTO test",
      },
    },
    // Upcoming SCHEDULED lessons across tomorrow & next 3 days
    {
      enrollment_id: aarav.enrollment.id,
      learner_id: aarav.learner.id,
      instructor_id: arjunInst.id,
      vehicle_id: car02.id,
      lesson_kind: "REGULAR",
      status: "SCHEDULED",
      start_time: atIst(9, 0, 1),
      end_time: atIst(9, 45, 1),
      duration_mins: 45,
      pickup_required: true,
      pickup_address: "Ideal Colony Metro Gate 1, Kothrud, Pune",
    },
    {
      enrollment_id: sneha.enrollment.id,
      learner_id: sneha.learner.id,
      instructor_id: kavitaInst.id,
      vehicle_id: car03.id,
      lesson_kind: "REGULAR",
      status: "SCHEDULED",
      start_time: atIst(8, 30, 1),
      end_time: atIst(9, 15, 1),
      duration_mins: 45,
      pickup_required: true,
      pickup_address: "D-Mart Junction, Baner, Pune",
    },
    {
      enrollment_id: vikram.enrollment.id,
      learner_id: vikram.learner.id,
      instructor_id: arjunInst.id,
      vehicle_id: scoot03.id,
      lesson_kind: "RTO_TEST",
      status: "SCHEDULED",
      start_time: atIst(10, 30, 2),
      end_time: atIst(11, 0, 2),
      duration_mins: 30,
      pickup_required: false,
    },
    {
      enrollment_id: omkar.enrollment.id,
      learner_id: omkar.learner.id,
      instructor_id: pradeepInst.id,
      vehicle_id: car05.id,
      lesson_kind: "REFRESHER",
      status: "SCHEDULED",
      start_time: atIst(17, 30, 1),
      end_time: atIst(18, 30, 1),
      duration_mins: 60,
      pickup_required: false,
    },
    {
      enrollment_id: divya.enrollment.id,
      learner_id: divya.learner.id,
      instructor_id: kavitaInst.id,
      vehicle_id: car08.id,
      lesson_kind: "REGULAR",
      status: "SCHEDULED",
      start_time: atIst(10, 0, 3),
      end_time: atIst(10, 45, 3),
      duration_mins: 45,
      pickup_required: true,
      pickup_address: "Magarpatta North Gate, Hadapsar, Pune",
    },
  ];

  for (const spec of lessonSpecs) {
    await ensureLesson(spec);
  }
  console.log("  Ensured realistic completed & upcoming lessons (with progress notes).");

  // 8. Licence Applications (variety of stages)
  const llIssued42 = dateOffsetIso(-42);
  const dates42 = computeLicenceDates(llIssued42);
  const llIssued12 = dateOffsetIso(-12);
  const dates12 = computeLicenceDates(llIssued12);

  const licenceSpecs = [
    {
      learner_id: aarav.learner.id,
      enrollment_id: aarav.enrollment.id,
      stage: "DL_ELIGIBLE",
      rto_office: "Pune RTO (MH-12)",
      ll_number: "MH12-LL-2026-9101",
      ll_issue_date: llIssued42,
      dl_eligible_date: dates42.dl_eligible_date,
      ll_expiry_date: dates42.ll_expiry_date,
      test_vehicle_id: car02?.id || null,
      notes: "Eligible for permanent DL test booking.",
    },
    {
      learner_id: sneha.learner.id,
      enrollment_id: sneha.enrollment.id,
      stage: "LL_ISSUED",
      rto_office: "Pune RTO (MH-12)",
      ll_number: "MH12-LL-2026-9102",
      ll_issue_date: llIssued12,
      dl_eligible_date: dates12.dl_eligible_date,
      ll_expiry_date: dates12.ll_expiry_date,
      test_vehicle_id: car03?.id || null,
      notes: "Completing mandatory 30-day LL waiting period.",
    },
    {
      learner_id: vikram.learner.id,
      enrollment_id: vikram.enrollment.id,
      stage: "DL_TEST_BOOKED",
      rto_office: "Pune RTO (MH-12)",
      ll_number: "MH12-LL-2026-9103",
      ll_issue_date: llIssued42,
      dl_eligible_date: dates42.dl_eligible_date,
      ll_expiry_date: dates42.ll_expiry_date,
      dl_test_date: atIst(10, 30, 2),
      test_vehicle_id: scoot02?.id || null,
      notes: "Scooter test slot confirmed at Pune RTO track.",
    },
    {
      learner_id: divya.learner.id,
      enrollment_id: divya.enrollment.id,
      stage: "DOCUMENTS_COLLECTED",
      rto_office: "Pune RTO (MH-12)",
      notes: "Aadhaar and photo collected; awaiting LL application submission.",
    },
  ];

  for (const lic of licenceSpecs) {
    const { data: existing } = await supabase
      .from("licence_applications")
      .select("id")
      .eq("learner_id", lic.learner_id)
      .maybeSingle();
    if (existing) continue;
    const { error } = await supabase.from("licence_applications").insert(lic);
    if (error) console.warn("  Licence skip:", error.message);
  }
  console.log("  Ensured realistic licence tracking records.");

  // 9. Quiz Attempts for new learners
  const quizSpecs = [
    { learner_id: aarav.learner.id, total_questions: 10, correct_answers: 9, score_percent: 90, passed: true, duration_seconds: 170 },
    { learner_id: vikram.learner.id, total_questions: 10, correct_answers: 9, score_percent: 90, passed: true, duration_seconds: 162 },
    { learner_id: sneha.learner.id, total_questions: 10, correct_answers: 7, score_percent: 70, passed: true, duration_seconds: 215 },
    { learner_id: divya.learner.id, total_questions: 10, correct_answers: 5, score_percent: 50, passed: false, duration_seconds: 260 },
  ];
  for (const q of quizSpecs) {
    const { data: existing } = await supabase
      .from("quiz_attempts")
      .select("id")
      .eq("learner_id", q.learner_id)
      .limit(1)
      .maybeSingle();
    if (existing) continue;
    await supabase.from("quiz_attempts").insert(q);
  }
  console.log("  Ensured quiz attempts.");

  // 10. Instructor Payroll records (previous month)
  const prevMonth = new Date();
  prevMonth.setUTCMonth(prevMonth.getUTCMonth() - 1);
  const periodMonth = `${prevMonth.getUTCFullYear()}-${String(prevMonth.getUTCMonth() + 1).padStart(2, "0")}`;

  const payrollSpecs = [
    { instructor_id: kavitaInst.id, total_lessons: 52, total_hours: 39.0, hourly_rate: 320.0, gross_pay: 12480.0, deductions: 0.0, net_pay: 12480.0, status: "PAID", paid_at: new Date().toISOString() },
    { instructor_id: arjunInst.id, total_lessons: 60, total_hours: 45.0, hourly_rate: 300.0, gross_pay: 13500.0, deductions: 0.0, net_pay: 13500.0, status: "PAID", paid_at: new Date().toISOString() },
    { instructor_id: pradeepInst.id, total_lessons: 40, total_hours: 30.0, hourly_rate: 310.0, gross_pay: 9300.0, deductions: 0.0, net_pay: 9300.0, status: "DRAFT", paid_at: null },
  ];

  for (const p of payrollSpecs) {
    const { data: existing } = await supabase
      .from("instructor_payroll")
      .select("id")
      .eq("instructor_id", p.instructor_id)
      .eq("period_month", periodMonth)
      .maybeSingle();
    if (existing) continue;
    const { error } = await supabase.from("instructor_payroll").insert({ ...p, period_month: periodMonth });
    if (error) console.warn("  Payroll skip:", error.message);
  }
  console.log("  Ensured realistic instructor payroll records.");

  console.log("\nRealistic sample data seeded successfully!");
  console.log("New sample logins (password: password123):");
  console.log("  Instructor (Morning, Woman): kavita.desai@firstgear.in");
  console.log("  Instructor (Full Day):       arjun.shinde@firstgear.in");
  console.log("  Instructor (Evening, Car):   pradeep.nair@firstgear.in");
  console.log("  Staff (Office):              neha.kadam@firstgear.in");
  console.log("  Learner (Paid, DL Eligible): aarav.kulkarni@example.in");
  console.log("  Learner (Partial 50%):       sneha.joshi@example.in");
  console.log("  Learner (Scooter, Paid):     vikram.chavan@example.in");
  console.log("  Learner (Unpaid gate test):  ananya.deshpande@example.in");
  console.log("  Learner (Refresher, Paid):   omkar.bhosale@example.in");
  console.log("  Learner (Overdue Partial):   divya.sawant@example.in");
}

run().catch((err) => {
  console.error("Realistic seed failed:", err);
  process.exit(1);
});
