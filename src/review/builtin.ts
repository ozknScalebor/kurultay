/**
 * The review skills Kurultay brings along: what a reviewer looks for, in general and in C++ and
 * Java by the standard the project builds with. They are used when a review has no skill of the
 * user's for that – a skill of the user's with the same name takes the place of one of these, and
 * skills tagged `review` with their own `languages:` are added beside them.
 */

export interface BuiltinSkill {
  name: string;
  description: string;
  languages: string[];
  standard?: string;
  body: string;
}

export const BUILTIN_REVIEW_SKILLS: BuiltinSkill[] = [
  {
    name: 'review-general',
    description: 'What every code review looks for: correctness, error handling, concurrency, security, tests, and how to tell a real problem from taste.',
    languages: [],
    body: `# Reviewing a change

Read the change as the person who will maintain it and as the user who will hit its bugs.

## What to look for, most important first
1. **Correctness** – does the code do what the merge request says? Follow each changed function with real values: the empty input, the single element, the last element, the value that is exactly at a limit, the null or missing one. Off-by-one, inverted conditions, a wrong operator, a copy-pasted line that was not adapted.
2. **Callers and callees** – a changed signature, a changed return value or a new precondition: open the places that call it (find_references, search) and check that each still holds. A change that is right in its own file and wrong for a caller is the most common thing a diff alone hides.
3. **Error handling** – every call that can fail: is the failure seen, and is the state still sound after it? Swallowed errors, a resource that is not released on the error path, a partial update that is not rolled back.
4. **Concurrency** – shared state touched from more than one thread or callback: the lock that guards it, the order locks are taken in, a check and an act that are not atomic, work done while a lock is held.
5. **Resources and lifetime** – what is opened, allocated or registered is closed, freed or unregistered on every path; nothing is used after it is gone.
6. **Security** – input from outside (network, file, user) that reaches a size, an index, a path, a command, a query or a format string without a check; secrets written to a log.
7. **Tests** – does a test fail without the change and pass with it? New behaviour and each fixed bug deserve one; say which case is not covered rather than "add tests".
8. **Clarity** – only where it will cost the next reader real time: a name that says the opposite of what the code does, a function that does two unrelated things, a comment that no longer matches.

## What not to comment on
- Formatting, brace style, import order: a formatter's work, not a reviewer's.
- A personal preference between two equally good ways.
- Code the merge request did not touch, unless the change breaks it.
- Something you have not checked. If you are not sure, read the code until you are – or leave it out.

## Each comment
- One problem per comment, on the line where it is.
- Say what goes wrong and when ("with an empty list \`items[0]\` throws"), not only that something is wrong.
- Say what to do instead; give the corrected lines when they are short and certain.
- Severity: **blocker** – wrong result, crash, data loss, security hole; **major** – a bug in a case that will happen, a missing check, a broken caller; **minor** – works, but fragile or misleading; **nit** – small and optional.

A change with nothing wrong gets no line comments: say so in the summary.`,
  },
  {
    name: 'review-cpp',
    description: 'C++ review for every standard: ownership and lifetime, undefined behaviour, exception safety, const and value semantics, headers.',
    languages: ['cpp'],
    body: `# C++ review

## Lifetime and ownership
- Who owns each object that is created? A raw \`new\` without a matching owner, a \`delete\` on a path that an exception or an early return skips.
- References, pointers, iterators, \`string_view\`/\`span\` and lambdas that capture by reference: does what they point to outlive them? Typical: returning a reference to a local, keeping an iterator across \`push_back\`/\`erase\`/\`insert\`, a captured \`this\` in a callback that runs after the object is destroyed, a reference into a container that rehashes.
- A class that owns a resource and declares one of destructor / copy / move must settle the others (rule of three/five) – or own it through a member that already does (rule of zero).
- A base class deleted through a base pointer needs a virtual destructor.

## Undefined behaviour
- Signed overflow, shifts by too many bits, out-of-range index, null dereference, use of an uninitialised or moved-from value, a narrowing conversion that loses the value, \`memcpy\`/\`memset\` on a non-trivial type, type punning through a cast.
- Mixed signed/unsigned comparisons and \`size_t\` arithmetic that can go below zero (\`size() - 1\` on an empty container).
- Order of evaluation: two unsequenced modifications, a function argument that depends on another.

## Exceptions and error paths
- After a throw in the middle of a function: is every invariant still true (basic guarantee), and is nothing leaked? RAII instead of manual cleanup.
- Destructors, \`swap\` and move operations should not throw; a throwing move makes containers copy.
- An error code that is returned and not looked at.

## Interfaces
- \`const\` where nothing is changed: parameters, member functions, locals.
- Expensive objects passed by value where a const reference would do; a returned reference or view into a temporary.
- Implicit conversions: single-argument constructors and conversion operators without \`explicit\`.
- \`override\` on every overriding function (C++11 and later); a signature that silently no longer overrides.

## Concurrency
- Data shared between threads without a mutex or an atomic; a lock taken in two orders; \`condition_variable::wait\` without a predicate; a detached thread that uses an object that may be gone.

## Headers and build
- A header that does not include what it uses, \`using namespace\` in a header, a definition in a header that is not \`inline\` (ODR), a macro where a constant or function would do.`,
  },
  {
    name: 'review-cpp-modern',
    description: 'C++11 and later: smart pointers, move semantics, auto, range-for, lambdas, constexpr and the standard library facilities that replace hand-written code.',
    languages: ['cpp'],
    standard: '>=11',
    body: `# Modern C++ (C++11 and later)

Suggest a newer facility only when the standard the project builds with has it – say which standard a suggestion needs.

- **Ownership**: \`std::unique_ptr\` for one owner (\`make_unique\` from C++14), \`shared_ptr\` only where ownership really is shared (\`make_shared\`); no owning raw pointers. A \`shared_ptr\` cycle leaks – one side should be \`weak_ptr\`.
- **Move**: \`std::move\` on a value that is used afterwards; \`std::move\` on a \`const\` object (it copies); \`return std::move(local)\` (prevents copy elision); a move constructor that is not \`noexcept\`; \`std::forward\` only on forwarding references.
- **auto**: \`auto x = expr\` that copies where a reference was meant (\`for (auto e : container)\` over large elements, \`auto\` from a function returning a reference); \`auto\` with a proxy type (\`vector<bool>\`, expression templates).
- **Lambdas**: default capture \`[&]\` or \`[=]\` in a lambda that outlives its scope; capture of \`this\` by a stored callback; from C++14 an init-capture can move an object in.
- **Initialisation**: braces with \`initializer_list\` constructors pick an unexpected overload (\`std::vector<int>{5, 0}\`); narrowing in braces is an error – good; members without a default initialiser left uninitialised.
- **\`nullptr\`**, \`enum class\`, \`override\`/\`final\`, \`= delete\`/\`= default\`, \`static_assert\`, \`constexpr\` where a value is known at compile time.
- **Library instead of hand-written code**: algorithms (\`find_if\`, \`any_of\`, \`accumulate\`) instead of index loops with a flag; \`std::array\` instead of C arrays; \`<chrono>\` instead of integers for time; \`std::mutex\` with \`lock_guard\`/\`unique_lock\` (\`scoped_lock\` from C++17) instead of manual lock/unlock.
- **From C++17**: \`std::optional\` instead of a sentinel value or an out-parameter with a bool; \`std::string_view\` for read-only string parameters (never store one that outlives its string; it need not be null-terminated); \`std::variant\` instead of a union with a tag; structured bindings; \`[[nodiscard]]\` on results that must be looked at; \`if (init; cond)\`; \`std::filesystem\`.
- **From C++20**: \`std::span\` instead of pointer and length; concepts instead of \`enable_if\`; ranges; \`<=>\`; \`std::format\`; \`std::jthread\`; designated initialisers; a coroutine frame that outlives what it references.
- **From C++23**: \`std::expected\` for a value or an error; \`std::print\`; deducing \`this\`.`,
  },
  {
    name: 'review-cpp-legacy',
    description: 'C++98/03 code bases: what is safe there, and what not to suggest because the standard does not have it.',
    languages: ['cpp'],
    standard: '<11',
    body: `# C++98/03

The project builds with a standard older than C++11: do not suggest \`auto\`, lambdas, range-for, \`nullptr\`, smart pointers from \`<memory>\` (\`std::unique_ptr\`, \`std::shared_ptr\`), move semantics, \`override\`, \`constexpr\`, brace initialisation or \`<thread>\` – they do not compile here.

- Ownership by hand: every \`new\` has one \`delete\` on every path, arrays with \`delete[]\`; prefer a small RAII class or \`std::auto_ptr\` (never in containers, it transfers on copy) to cleanup code before each return.
- The rule of three: a class with a destructor that releases something needs a copy constructor and a copy assignment – or both declared private and not defined.
- \`NULL\` passed to an overloaded function picks the integer overload.
- Exception specifications (\`throw()\`) terminate the program when broken.
- \`std::vector<T>::data()\` does not exist: \`&v[0]\` is undefined on an empty vector.
- No \`long long\` or fixed-width integer types in the standard: check what the project uses.`,
  },
  {
    name: 'review-java',
    description: 'Java review for every version: null handling, equals/hashCode, exceptions, resources, collections, concurrency, API design.',
    languages: ['java'],
    body: `# Java review

## Correctness
- **Null**: a value that can be null (a map lookup, a field set later, a parameter from outside) dereferenced without a check; auto-unboxing of a null \`Integer\`/\`Boolean\`; \`equals\` called on the possibly-null side (\`"x".equals(s)\`, or \`Objects.equals\`).
- **Equality**: \`==\` on strings or boxed numbers; \`equals\` overridden without \`hashCode\` (or with different fields); a mutable field in \`hashCode\` of a key in a \`HashMap\`/\`HashSet\`; \`compareTo\` inconsistent with \`equals\`.
- **Numbers**: integer overflow in sizes, sums and time arithmetic (\`int\` milliseconds, \`a + b\` before a cast to \`long\`); integer division where a fraction was meant; \`float\`/\`double\` for money; comparing floating point with \`==\`.
- **Collections**: modifying a collection while iterating over it; \`Arrays.asList\`/\`List.of\` results that are fixed-size or immutable; a returned internal collection that callers can change; \`remove(int)\` vs \`remove(Object)\` on a \`List<Integer>\`.
- **Switch and enums**: a missing \`break\`, a missing case for a new enum constant, \`ordinal()\` used as data.

## Exceptions and resources
- A resource (stream, connection, lock, cursor) that is not closed on every path: try-with-resources (Java 7 and later), or \`finally\`.
- A caught exception that is swallowed or logged without its cause; \`catch (Exception)\` that also hides programming errors; an \`InterruptedException\` caught without restoring the interrupt flag.
- An exception thrown from \`finally\` hides the first one; a \`return\` in \`finally\` discards it.

## Concurrency
- A field read and written by several threads without \`synchronized\`, \`volatile\` or an atomic class; check-then-act on a shared map (\`containsKey\` then \`put\` – use \`computeIfAbsent\`/\`putIfAbsent\`).
- Synchronising on a public or interned object (\`this\`, a string literal, a boxed value); two locks taken in different orders.
- \`SimpleDateFormat\`, \`HashMap\`, \`ArrayList\` shared between threads; a non-thread-safe lazy singleton.
- Work on the UI thread that blocks it (Swing/SWT/JavaFX) and UI access from a background thread.

## Design
- A public API that changed: every implementer and caller in the project (find_references), and for OSGi bundles the exported packages and their versions.
- Mutable static state; a constructor that calls an overridable method or lets \`this\` escape.
- Visibility wider than needed; a class that should be final or a field that should be \`final\`.
- Logging: string concatenation in a log call that is usually off, a secret or personal data in a message, an error logged and thrown again.`,
  },
  {
    name: 'review-java-modern',
    description: 'Java 8 and later: Optional, streams, lambdas, java.time, and the newer language features by version (var, records, switch expressions, pattern matching, virtual threads).',
    languages: ['java'],
    standard: '>=8',
    body: `# Modern Java (8 and later)

Suggest a newer feature only when the version the project builds with has it – say which version it needs.

- **Optional**: as a return type for "may be absent", not as a field or a parameter; \`get()\` without \`isPresent()\` – use \`orElse\`, \`orElseThrow\`, \`map\`, \`ifPresent\`; \`orElse(expensive())\` evaluates always – \`orElseGet\`.
- **Streams**: a stream used twice; side effects in \`map\`/\`filter\`; \`parallel()\` on shared mutable state or on small data; \`Collectors.toMap\` with duplicate keys throws; a stream of a resource (\`Files.lines\`) that is not closed; a loop that was clearer than the stream that replaced it.
- **Lambdas**: capturing a mutable variable through a one-element array; a checked exception hidden in a wrapper.
- **java.time** instead of \`Date\`/\`Calendar\`; a time zone taken implicitly from the machine.
- **Java 9–11**: \`List.of\`/\`Map.of\` are immutable and reject null; \`var\` (10) where the type is not obvious from the right-hand side hurts; \`String.isBlank\`, \`strip\`, \`Files.readString\` (11).
- **Java 14–17**: switch expressions (exhaustive, no fall-through); text blocks; records for plain data (their arrays and collections are still mutable); \`instanceof\` with a pattern; sealed types.
- **Java 21**: pattern matching for switch and record patterns (order of cases, a missing \`default\` on non-sealed types); virtual threads (no pooling; \`synchronized\` around blocking I/O pins the carrier thread; thread-locals per task); sequenced collections.`,
  },
  {
    name: 'review-java-legacy',
    description: 'Java 7 and older: what is safe there, and what not to suggest because the version does not have it.',
    languages: ['java'],
    standard: '<8',
    body: `# Java 7 and older

The project builds with a Java version before 8: do not suggest lambdas, streams, \`Optional\`, \`java.time\`, default methods, \`var\`, records, text blocks or switch expressions – they do not compile here.

- Resources: try-with-resources exists from Java 7; before it, close in \`finally\`, each close in its own try.
- Anonymous inner classes keep a reference to the outer object: a listener registered and never removed keeps it alive.
- \`Date\`, \`Calendar\` and \`SimpleDateFormat\` are mutable and not thread-safe: no sharing, defensive copies in getters.
- The diamond operator and strings in \`switch\` need Java 7; multi-catch too.
- Raw types and unchecked casts: a \`ClassCastException\` far from its cause.`,
  },
  {
    name: 'review-c',
    description: 'C review: memory, buffers and string functions, integer conversions, error returns, undefined behaviour.',
    languages: ['c'],
    body: `# C review

- **Memory**: every \`malloc\`/\`calloc\`/\`realloc\` result checked; freed exactly once on every path, including the error paths; no use after \`free\`; \`realloc\` assigned to a temporary first (the old pointer is lost on failure).
- **Buffers and strings**: a copy without a size (\`strcpy\`, \`strcat\`, \`sprintf\`, \`gets\`); \`strncpy\` that leaves no terminator; a size in elements where bytes are needed (\`sizeof(ptr)\` instead of the array's size); a length from outside used as a size or an index without a bound; room for the terminating NUL.
- **Integers**: signed overflow; a negative value converted to \`size_t\`; a multiplication of sizes that overflows before \`malloc\`; \`char\` used as an index or passed to \`<ctype.h>\` functions without a cast to \`unsigned char\`; truncation on assignment to a narrower type.
- **Errors**: return values that are ignored (\`read\`, \`write\`, \`fclose\`, \`snprintf\`); \`errno\` read after another call changed it; a partial read or write treated as complete; cleanup with one exit label instead of repeated code.
- **Undefined behaviour**: uninitialised locals, out-of-bounds pointer arithmetic, aliasing through an incompatible pointer type, a returned pointer to a local, a missing \`return\` in a non-void function, a format string that does not match its arguments.
- **Concurrency and signals**: shared variables without a lock or \`volatile sig_atomic_t\`; non-reentrant functions in a signal handler or in two threads (\`strtok\`, \`localtime\`).
- **Interfaces**: \`const\` on pointers that are only read; \`static\` on functions and variables private to a file; macros with unparenthesised arguments or arguments evaluated twice.`,
  },
];
