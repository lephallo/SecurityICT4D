const express = require("express");
const cors = require("cors");
const bcrypt = require("bcrypt");
const multer = require("multer");
const path = require("path");
const { Pool } = require("pg");
require("dotenv").config();
//const path = require('path');


const app = express();
const PORT = process.env.PORT || 5000;

// Middleware
app.use(cors());
app.use(express.json());
app.use("/uploads", express.static(path.join(__dirname, "uploads"))); // serve profile images
// Serve static files from uploads directory

// PostgreSQL Pool
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

// Multer setup (optional file upload)
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, "./uploads/"),
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    cb(null, uniqueSuffix + path.extname(file.originalname));
  },
});
const upload = multer({ storage });

// Test DB connection
(async () => {
  try {
    const res = await pool.query("SELECT NOW()");
    console.log("✅ Database connected successfully", res.rows[0].now);
  } catch (err) {
    console.error("❌ Database connection failed", err.message);
  }
})();

// -------------------
// ROUTES
// -------------------

// Test server
app.get("/", (req, res) => res.send("Server is running"));

// -------------------
// REGISTER USER
// -------------------
app.post("/api/register", async (req, res) => {
  try {
    const { fullName, email, password, userType } = req.body;

    if (!fullName || !email || !password || !userType)
      return res.status(400).json({ error: "Missing required fields" });

    if (!["Student", "Teacher", "Admin"].includes(userType))
      return res.status(400).json({ error: "Invalid user role" });

    const hashedPassword = await bcrypt.hash(password, 10);

    const query = `
      INSERT INTO users (full_name, email, password_hash, user_type)
      VALUES ($1, $2, $3, $4)
      RETURNING id, full_name, email, user_type
    `;
    const values = [fullName, email, hashedPassword, userType];

    const result = await pool.query(query, values);
    res.status(201).json({
      message: "User registered successfully",
      user: result.rows[0],
    });
  } catch (err) {
    console.error("Register error:", err);
    if (err.code === "23505") {
      return res.status(400).json({ error: "Email already exists" });
    }
    res.status(500).json({ error: "Server error" });
  }
});

// -------------------
// LOGIN USER
// -------------------
app.post("/api/login", async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password)
      return res.status(400).json({ error: "Missing email or password" });

    const result = await pool.query("SELECT * FROM users WHERE email = $1", [
      email,
    ]);

    if (result.rows.length === 0)
      return res.status(400).json({ error: "Invalid email or password" });

    const user = result.rows[0];

    // Ensure password_hash exists before comparing
    const isMatch =
      user.password_hash && user.password_hash.length > 0
        ? await bcrypt.compare(password, user.password_hash)
        : false;

    if (!isMatch)
      return res.status(400).json({ error: "Invalid email or password" });

    // Update last login timestamp
    await pool.query("UPDATE users SET last_login = NOW() WHERE id = $1", [
      user.id,
    ]);

    // Exclude password_hash from response
    const { password_hash, ...userData } = user;

    res.json({ message: "Login successful", user: userData });
  } catch (err) {
    console.error("Login error:", err);
    res.status(500).json({ error: "Server error" });
  }
});

// -------------------
// GET ALL USERS (Admin)
// -------------------
app.get("/api/users", async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT id, full_name, email, user_type FROM users ORDER BY id ASC"
    );
    res.json(result.rows);
  } catch (err) {
    console.error("Fetch users error:", err);
    res.status(500).json({ error: "Server error" });
  }
});

// -------------------
// ADD USER (Admin / ManageUsers)
// -------------------
app.post("/api/users/add", async (req, res) => {
  try {
    // Accept multiple possible keys for frontend compatibility
    const role = req.body.role || req.body.user_type || req.body.userType;
    const fullName = req.body.fullName || req.body.full_name || req.body.fullname;
    const email = req.body.email;
    const password = req.body.password;

    if (!fullName || !email || !password)
      return res.status(400).json({ error: "Missing required fields" });

    const normalizedRole = role ? String(role).trim() : "Student";
    if (!["Student", "Teacher", "Admin"].includes(normalizedRole))
      return res.status(400).json({ error: "Invalid user role" });

    const hashedPassword = await bcrypt.hash(password, 10);

    const query = `
      INSERT INTO users (full_name, email, password_hash, user_type)
      VALUES ($1, $2, $3, $4)
      RETURNING id, full_name, email, user_type
    `;
    const values = [fullName, email, hashedPassword, normalizedRole];

    const result = await pool.query(query, values);
    res.status(201).json({
      message: "User added successfully",
      user: result.rows[0],
    });
  } catch (err) {
    console.error("Add user error:", err);
    if (err.code === "23505") {
      return res.status(400).json({ error: "Email already exists" });
    }
    res.status(500).json({ error: "Server error" });
  }
});

// -------------------
// DELETE USER (Admin)
// -------------------
app.delete("/api/users/delete/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const result = await pool.query("DELETE FROM users WHERE id = $1", [id]);

    if (result.rowCount === 0)
      return res.status(404).json({ error: "User not found" });

    res.json({ message: "User deleted successfully" });
  } catch (err) {
    console.error("Delete user error:", err);
    res.status(500).json({ error: "Server error" });
  }
});

// -------------------
// QUIZ ROUTES
// -------------------

// Use the SAME multer storage you defined above (DO NOT re-declare it)
const uploadQuizImage = multer({ storage });

// Create quiz
app.post("/api/quizzes/create", uploadQuizImage.single("image"), async (req, res) => {
  try {
    const { quizName, introduction, questions, userId } = req.body;

    if (!quizName) return res.status(400).json({ error: "Quiz name required" });
    if (!questions) return res.status(400).json({ error: "Questions missing" });

    const parsedQuestions = JSON.parse(questions);

    if (parsedQuestions.length > 10)
      return res.status(400).json({ error: "Max 10 questions allowed" });

    // Save quiz
    const quizResult = await pool.query(
      `INSERT INTO quizzes (quiz_name, introduction, image_url, created_by)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [quizName, introduction, req.file?.filename || null, userId]
    );

    const quizId = quizResult.rows[0].id;

    // Save questions + options
    for (let q of parsedQuestions) {
      const qResult = await pool.query(
        `INSERT INTO quiz_questions (quiz_id, question_text, correct_answer)
         VALUES ($1, $2, $3) RETURNING id`,
        [quizId, q.question, q.correct]
      );

      const questionId = qResult.rows[0].id;

      // Save options
      for (let i = 0; i < q.options.length; i++) {
        await pool.query(
          `INSERT INTO quiz_options (question_id, option_label, option_text)
           VALUES ($1, $2, $3)`,
          [questionId, String.fromCharCode(65 + i), q.options[i]]
        );
      }
    }

    res.json({ message: "Quiz saved successfully", quizId });

  } catch (err) {
    console.error("Quiz creation error:", err);
    res.status(500).json({ error: "Server error" });
  }
});
// Get user by ID
app.get("/api/user/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const result = await pool.query(
      "SELECT id, full_name, email, user_type FROM users WHERE id = $1",
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: "User not found" });
    }

    res.json(result.rows[0]);
  } catch (err) {
    console.error("Error fetching user:", err);
    res.status(500).json({ error: "Server error" });
  }
});

// Get user by ID - UPDATED VERSION
app.get("/api/user/:id", async (req, res) => {
  try {
    const { id } = req.params;
    
    if (!id || id === "undefined") {
      return res.status(400).json({ error: "User ID is required" });
    }

    const result = await pool.query(
      `SELECT 
        id, 
        full_name, 
        email, 
        user_type, 
        date_of_birth, 
        id_number, 
        profile_image
       FROM users 
       WHERE id = $1`,
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: "User not found" });
    }

    const user = result.rows[0];
    
    res.json({
      id: user.id,
      full_name: user.full_name,
      email: user.email,
      user_type: user.user_type,
      date_of_birth: user.date_of_birth,
      id_number: user.id_number,
      profile_image: user.profile_image
    });
  } catch (err) {
    console.error("Error fetching user:", err);
    res.status(500).json({ error: "Server error while fetching user data" });
  }
});
// Get a quiz with questions and options
// Get all quizzes for student dashboard
app.get("/api/quizzes", async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT id, quiz_name, introduction, image_url, created_by, 
             created_at
      FROM quizzes 
      ORDER BY created_at DESC
    `);
    res.json(result.rows);
  } catch (err) {
    console.error("Error fetching quizzes:", err);
    res.status(500).json({ error: "Server error" });
  }
});

// Get a specific quiz with questions and options
app.get("/api/quizzes/:id", async (req, res) => {
  const quizId = req.params.id;

  try {
    // Fetch the quiz details
    const quizResult = await pool.query(
      `SELECT id, quiz_name, introduction, image_url, created_by
       FROM quizzes
       WHERE id = $1`,
      [quizId]
    );

    if (quizResult.rows.length === 0) {
      return res.status(404).json({ error: "Quiz not found" });
    }

    const quiz = quizResult.rows[0];

    // Fetch questions for this quiz
    const questionsResult = await pool.query(
      `SELECT id, question_text, correct_answer
       FROM quiz_questions
       WHERE quiz_id = $1
       ORDER BY id ASC`,
      [quizId]
    );

    const questions = questionsResult.rows;

    // Fetch options for all questions
    for (let q of questions) {
      const optionsResult = await pool.query(
        `SELECT option_label, option_text
         FROM quiz_options
         WHERE question_id = $1
         ORDER BY option_label ASC`,
        [q.id]
      );

      q.options = optionsResult.rows;
    }

    // Attach questions to the quiz
    quiz.questions = questions;

    res.json(quiz);
  } catch (err) {
    console.error("Error fetching quiz:", err);
    res.status(500).json({ error: "Server error" });
  }
});

// Submit quiz and calculate score
app.post("/api/quizzes/:id/submit", async (req, res) => {
  const quizId = req.params.id;
  const { answers, userId } = req.body;

  try {
    // Fetch questions with correct answers
    const questionsResult = await pool.query(
      `SELECT id, question_text, correct_answer
       FROM quiz_questions 
       WHERE quiz_id = $1`,
      [quizId]
    );

    const questions = questionsResult.rows;
    let correctCount = 0;

    // Calculate score
    questions.forEach(question => {
      if (answers[question.id] === question.correct_answer) {
        correctCount++;
      }
    });

    const score = Math.round((correctCount / questions.length) * 100);

    // Save the attempt to quiz_results table (using your schema)
    await pool.query(
      `INSERT INTO quiz_results (quiz_id, user_id, score)
       VALUES ($1, $2, $3)`,
      [quizId, userId, score]
    );

    // Return detailed results
    res.json({
      score: score,
      correctCount,
      totalQuestions: questions.length,
      answers: questions.map(q => ({
        questionId: q.id,
        correctAnswer: q.correct_answer,
        userAnswer: answers[q.id],
        isCorrect: answers[q.id] === q.correct_answer
      }))
    });

  } catch (err) {
    console.error("Error submitting quiz:", err);
    res.status(500).json({ error: "Server error" });
  }
});
// -------------------
// UPDATE USER PROFILE
// -------------------
// Get user by ID - SIMPLIFIED
app.get("/api/user/:id", async (req, res) => {
  try {
    const { id } = req.params;
    
    if (!id || id === "undefined") {
      return res.status(400).json({ error: "User ID is required" });
    }

    const result = await pool.query(
      `SELECT 
        id, 
        full_name, 
        email, 
        user_type, 
        profile_image
       FROM users 
       WHERE id = $1`,
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: "User not found" });
    }

    const user = result.rows[0];
    
    res.json(user);
  } catch (err) {
    console.error("Error fetching user:", err);
    res.status(500).json({ error: "Server error while fetching user data" });
  }
});

// Update user profile - SIMPLIFIED
app.put("/api/update-profile/:id", upload.single("profileImage"), async (req, res) => {
  try {
    const { id } = req.params;
    const { fullName, email, password } = req.body;

    console.log("Updating profile for user ID:", id);

    // Check if user exists
    const userCheck = await pool.query("SELECT id, email FROM users WHERE id = $1", [id]);
    if (userCheck.rows.length === 0) {
      return res.status(404).json({ error: "User not found" });
    }

    const existingUser = userCheck.rows[0];

    // Check if email is being changed and if it's already taken by another user
    if (email && email !== existingUser.email) {
      const emailCheck = await pool.query(
        "SELECT id FROM users WHERE email = $1 AND id != $2",
        [email, id]
      );
      if (emailCheck.rows.length > 0) {
        return res.status(400).json({ error: "Email already exists" });
      }
    }

    let updateFields = [];
    let updateValues = [];
    let paramCount = 1;

    // Build dynamic update query
    if (fullName) {
      updateFields.push(`full_name = $${paramCount}`);
      updateValues.push(fullName);
      paramCount++;
    }

    if (email) {
      updateFields.push(`email = $${paramCount}`);
      updateValues.push(email);
      paramCount++;
    }

    if (password && password.trim() !== "") {
      if (password.length < 6) {
        return res.status(400).json({ error: "Password must be at least 6 characters long" });
      }
      const hashedPassword = await bcrypt.hash(password, 10);
      updateFields.push(`password = $${paramCount}`);
      updateValues.push(hashedPassword);
      paramCount++;
    }

    if (req.file) {
      updateFields.push(`profile_image = $${paramCount}`);
      updateValues.push(req.file.filename);
      paramCount++;
    }

    if (updateFields.length === 0) {
      return res.status(400).json({ error: "No fields to update" });
    }

    // Add the user ID as the last parameter
    updateValues.push(id);
    
    const query = `
      UPDATE users 
      SET ${updateFields.join(", ")}, updated_at = CURRENT_TIMESTAMP
      WHERE id = $${paramCount}
      RETURNING 
        id, 
        full_name, 
        email, 
        user_type, 
        profile_image
    `;

    const result = await pool.query(query, updateValues);
    
    if (result.rows.length === 0) {
      return res.status(500).json({ error: "Failed to update profile" });
    }

    const updatedUser = result.rows[0];
    
    res.json({
      message: "Profile updated successfully",
      user: updatedUser
    });

  } catch (err) {
    console.error("Error updating profile:", err);
    
    if (err.code === "23505") {
      return res.status(400).json({ error: "Email already exists" });
    }
    
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: "File too large. Maximum size is 5MB." });
      }
    }
    
    res.status(500).json({ error: "Server error while updating profile" });
  }
});

// -------------------
// ADMIN DASHBOARD ROUTES
// -------------------

// GET all users
// ===============================
// GET ALL USERS
// ===============================
app.get("/api/users", async (req, res) => {
  try {
    const query = `
      SELECT id, full_name, user_type
      FROM users
      ORDER BY id ASC
    `;

    const result = await pool.query(query);

    // Separate by role
    const users = result.rows;

    const stats = {
      total_users: users.length,
      total_students: users.filter(u => u.user_type === "Student").length,
      total_teachers: users.filter(u => u.user_type === "Teacher").length,
      total_admins: users.filter(u => u.user_type === "Admin").length,
    };

    res.status(200).json({ users, stats });

  } catch (err) {
    console.error("Fetch users error:", err.message);
    res.status(500).json({ error: "Server error fetching users" });
  }
});
app.get("/api/quiz-results", async (req, res) => {
  try {
    const query = `
      SELECT
        qr.id,
        qr.score,
        qr.created_at AS submitted_at,
        u.full_name AS user_name,
        q.quiz_name
      FROM quiz_results qr
      INNER JOIN users u ON qr.student_id = u.id
      INNER JOIN quizzes q ON qr.quiz_id = q.id
      ORDER BY qr.created_at DESC
    `;

    const result = await pool.query(query);

    res.status(200).json(result.rows);

  } catch (err) {
    console.error("Quiz results error:", err.message);
    res.status(500).json({ error: "Server error fetching quiz results" });
  }
});
app.get("/api/quiz-attempts", async (req, res) => {
  try {
    const query = `
      SELECT COUNT(*) AS attempts
      FROM quiz_results
    `;

    const result = await pool.query(query);
    res.status(200).json(result.rows[0]);

  } catch (err) {
    console.error("Quiz attempts error:", err.message);
    res.status(500).json({ error: "Server error fetching quiz attempts" });
  }
});

// Add Material
// ✅ Add Material
// ✅ Add Material - FIXED PATH FORMAT
app.post("/api/materials", upload.fields([
  { name: "courseImage", maxCount: 1 },
  { name: "pdfFile", maxCount: 1 },
  { name: "videoFile", maxCount: 1 }
]), async (req, res) => {
  try {
    const { courseName, materialTitle, materialType, textContent, videoUrl } = req.body;

    // FIX: Convert backslashes to forward slashes for URLs
    const courseImage = req.files["courseImage"] 
      ? `/uploads/${req.files["courseImage"][0].filename.replace(/\\/g, '/')}` 
      : null;

    const pdfFile = req.files["pdfFile"] 
      ? `/uploads/${req.files["pdfFile"][0].filename.replace(/\\/g, '/')}` 
      : null;

    const videoFile = req.files["videoFile"] 
      ? `/uploads/${req.files["videoFile"][0].filename.replace(/\\/g, '/')}` 
      : videoUrl || null;

    const fileUrl = materialType === "pdf" ? pdfFile :
                    materialType === "video" ? videoFile : null;

    // Insert into database
    const result = await pool.query(
      `INSERT INTO materials 
       (course_name, material_title, material_type, file_url, text_content, course_image)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [courseName, materialTitle, materialType, fileUrl, textContent, courseImage]
    );

    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Server error" });
  }
});
// ✅ Get all materials
app.get("/api/materials", async (req, res) => {
  try {
    const result = await pool.query("SELECT * FROM materials ORDER BY id DESC");
    res.json(result.rows);
  } catch (error) {
    console.error("Error fetching materials:", error);
    res.status(500).json({ error: "Failed to fetch materials" });
  }
});

// Get materials (Neon compatible)
// Get all materials
app.get("/api/materials", async (req, res) => {
  try {
    const result = await pool.query("SELECT * FROM materials ORDER BY id DESC");
    res.json(result.rows);
  } catch (error) {
    console.error("Error fetching materials:", error);
    res.status(500).json({ error: "Failed to fetch materials" });
  }
});
// DELETE /api/materials/:id
app.delete("/api/materials/:id", async (req, res) => {
  const { id } = req.params;
  try {
    const result = await pool.query("DELETE FROM materials WHERE id = $1 RETURNING *", [id]);
    if (result.rowCount === 0) {
      return res.status(404).json({ message: "Material not found" });
    }
    res.json({ message: "Material deleted successfully", material: result.rows[0] });
  } catch (err) {
    console.error("Error deleting material:", err.message);
    res.status(500).json({ error: "Server error" });
  }
});
// GET all students
// GET all students
app.get("/api/students", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT full_name, email
       FROM users
       WHERE user_type = 'Student'
       ORDER BY full_name ASC`
    );

    return res.json(result.rows);
  } catch (error) {
    console.error("Error fetching students:", error);
    return res.status(500).json({ error: "Failed to fetch students" });
  }
});


// -------------------
// START SERVER
// -------------------
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
