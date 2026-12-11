const router = require('express').Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { validateRegister, validateLogin } = require('../middleware/validate');

router.post('/register', validateRegister, async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const { companyName, username, password, name } = req.body;

    const slug = companyName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    const existing = await prisma.company.findUnique({ where: { slug } });
    if (existing) return res.status(400).json({ error: 'A company with a similar name already exists' });

    const existingUser = await prisma.user.findUnique({ where: { username } });
    if (existingUser) return res.status(400).json({ error: 'Username already taken' });

    const company = await prisma.company.create({ data: { name: companyName, slug } });

    const hashedPassword = await bcrypt.hash(password, 10);
    const user = await prisma.user.create({
      data: { username, password: hashedPassword, name, role: 'admin', companyId: company.id }
    });

    const defaults = [
      { key: 'currency', value: 'ZMW', companyId: company.id },
      { key: 'businessName', value: companyName, companyId: company.id },
      { key: 'currencySymbol', value: 'K', companyId: company.id }
    ];
    for (const s of defaults) {
      await prisma.setting.create({ data: s });
    }

    const token = jwt.sign({ id: user.id, username: user.username, role: user.role, companyId: company.id }, process.env.JWT_SECRET, { expiresIn: '7d' });
    res.status(201).json({ token, user: { id: user.id, username: user.username, name: user.name, role: user.role, companyId: company.id, companyName: company.name } });
  } catch (err) {
    console.error(err); res.status(500).json({ error: 'Something went wrong' });
  }
});

// Phone keyboards capitalise the first letter and autocomplete adds a trailing space, so a login
// that misses on the exact username retries ignoring case, but only when exactly one account
// matches that way: two usernames differing only in case are never confused.
async function findLoginUser(prisma, rawUsername) {
  const username = rawUsername.trim();
  const exact = await prisma.user.findUnique({ where: { username }, include: { company: true } });
  if (exact) return exact;
  const loose = await prisma.user.findMany({ where: { username: { equals: username, mode: 'insensitive' } }, include: { company: true }, take: 2 });
  return loose.length === 1 ? loose[0] : null;
}

router.post('/login', validateLogin, async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const { username, password } = req.body;

    const user = await findLoginUser(prisma, username);
    if (!user) return res.status(401).json({ error: 'Invalid credentials' });

    const valid = await bcrypt.compare(password, user.password);
    if (!valid) return res.status(401).json({ error: 'Invalid credentials' });

    if (user.company && !user.company.isActive) {
      return res.status(403).json({ error: 'Your company account has been suspended. Contact the system administrator.' });
    }

    let consultantId = null;
    let isSupervisor = false;
    if (user.role === 'consultant') {
      const c = await prisma.consultant.findUnique({ where: { userId: user.id }, select: { id: true, isSupervisor: true } });
      consultantId = c?.id || null;
      isSupervisor = !!c?.isSupervisor;
    }

    const token = jwt.sign(
      { id: user.id, username: user.username, role: user.role, companyId: user.companyId },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );

    res.json({
      token,
      user: { id: user.id, username: user.username, name: user.name, role: user.role, companyId: user.companyId, companyName: user.company?.name || null, consultantId, isSupervisor }
    });
  } catch (err) {
    console.error(err); res.status(500).json({ error: 'Something went wrong' });
  }
});

router.get('/me', require('../middleware/auth').authenticate, async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      include: { company: true }
    });
    if (!user) return res.status(401).json({ error: 'User not found' });
    let consultantId = null;
    let isSupervisor = false;
    if (user.role === 'consultant') {
      const c = await prisma.consultant.findUnique({ where: { userId: user.id }, select: { id: true, isSupervisor: true } });
      consultantId = c?.id || null;
      isSupervisor = !!c?.isSupervisor;
    }
    res.json({ id: user.id, username: user.username, name: user.name, role: user.role, companyId: user.companyId, companyName: user.company?.name || null, consultantId, isSupervisor });
  } catch (err) {
    console.error(err); res.status(500).json({ error: 'Something went wrong' });
  }
});

module.exports = router;
