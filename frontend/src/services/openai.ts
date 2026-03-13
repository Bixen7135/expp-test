import type { ExamConfig, TaskConfig, Question, TaskGenerationPlan, TaskPlanItem } from '../types/exam';
import pThrottle from 'p-throttle';

// Backend API endpoint for OpenAI requests
const API_BASE_URL = '/api/openai/chat';

// Throttle function to limit API calls
const throttle = pThrottle({
  limit: 5,
  interval: 60000
});

// Call backend endpoint instead of direct OpenAI API
async function callOpenAI(messages: any[], model = 'gpt-4o-mini', temperature?: number, max_tokens?: number) {
  const response = await fetch(API_BASE_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messages,
      model,
      ...(temperature !== undefined && { temperature }),
      ...(max_tokens !== undefined && { max_tokens }),
    }),
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({ error: 'Unknown error' }));
    const error = new Error(errorData.error || `HTTP error! status: ${response.status}`);
    (error as any).status = response.status;
    throw error;
  }

  return await response.json();
}

export const throttledCompletion = throttle(async (messages: any[]) => {
  return await callOpenAI(messages, 'gpt-4o-mini');
});

// Export a compatible interface for backward compatibility
export const openai = {
  chat: {
    completions: {
      create: async (params: { model?: string; messages: any[]; temperature?: number; max_tokens?: number }) => {
        return await callOpenAI(
          params.messages,
          params.model || 'gpt-4o-mini',
          params.temperature,
          params.max_tokens
        );
      },
    },
  },
};


interface OpenAIError {
  message: string;
  code?: string;
  details?: any;
}


async function handleOpenAIRequest<T>(
  operation: () => Promise<T>,
  errorContext: string
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    console.error(`OpenAI ${errorContext} error:`, error);
    const message = error instanceof Error ? error.message : 'Unknown error occurred';
    throw new Error(`Error in ${errorContext}: ${message}`);
  }
}


const MAX_RETRIES = 3;
const RETRY_DELAY = 2000;

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const retryWithBackoff = async <T>(
  operation: () => Promise<T>,
  retries = MAX_RETRIES
): Promise<T> => {
  try {
    return await operation();
  } catch (error) {
    if (retries > 0 && error instanceof Error) {
      await wait(RETRY_DELAY * (MAX_RETRIES - retries + 1));
      return retryWithBackoff(operation, retries - 1);
    }
    throw error;
  }
};


export const generateExamQuestions = async (config: ExamConfig): Promise<Question[]> => {
  return handleOpenAIRequest(async () => {
    const { sections } = config;
    const questionsPerSection = Math.ceil(20 / sections.length);
    const allQuestions: Question[] = [];

    for (const section of sections) {
      const prompt = createExamPrompt({
        ...config,
        currentSection: section,
        questionsNeeded: questionsPerSection,
        currentTopics: config.topics
      });

      const completion = await throttledCompletion([
        { role: "system", content: createSystemPrompt(config) },
        { role: "user", content: prompt }
      ]);

      if (!completion.choices[0]?.message?.content) {
        throw new Error('No content generated');
      }

      const sectionQuestions = parseQuestions(completion.choices[0].message.content, config);
      allQuestions.push(...sectionQuestions.map(q => ({
        ...q,
        type: section,
        id: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`
      })));
    }

    return allQuestions;
  }, 'exam generation');
};


function createExamPrompt(config: ExamConfig & { 
  currentSection: string;
  questionsNeeded: number;
  currentTopics: string[];
}): string {
  const { currentSection, questionsNeeded, currentTopics, type } = config;

  return `Generate ${questionsNeeded} professionally crafted questions for the ${type} examination ${currentSection} section.

Topic Coverage: ${currentTopics.join(', ')}

CRITICAL INSTRUCTION: Base all tasks, terminology, and difficulty level on the **Cambridge International Examination A/AS-level** and **AQA Computer Science** style.

Mandatory Question Format:
---START QUESTION---
TEXT: [Precisely formulated question text]
TYPE: ${currentSection}
TOPIC: [one of: ${currentTopics.join(', ')}]
DIFFICULTY: [easy/medium/hard]
ANSWER: [definitive correct answer]
SOLUTION: [comprehensive solution methodology]
${currentSection === 'Multiple Choice' ? 'OPTIONS: ["A) option1", "B) option2", "C) option3", "D) option4"]' : ''}
---END QUESTION---

Quality Standards:
1. Complete question formatting with all required elements
2. Detailed, pedagogically sound solutions and explanations
3. Strict adherence to ${type} examination standards for ${currentSection}
4. Professional LaTeX mathematical notation: \\( \\) for inline, \\[ \\] for display
5. Appropriate difficulty calibration for ${type} examination level
6. Cambridge/AQA style terminology and assessment approach`;
}


function createSystemPrompt(config: ExamConfig): string {
  return `You are a professional educational content creator specializing in ${config.type} examinations.

Your expertise includes:
- Creating pedagogically sound assessment materials
- Ensuring content aligns with international educational standards
- Maintaining academic rigor and precision
- Delivering comprehensive learning solutions

Content Requirements:
1. Strict adherence to specified formatting protocols
2. Crystal-clear, unambiguous question construction
3. Complete, step-by-step solutions with detailed explanations
4. Appropriate difficulty calibration for ${config.type} examination level
5. Professional mathematical notation implementation

Mathematical Notation Standards:
- Inline expressions: \\(x^2 + y^2\\)
- Display equations: \\[\\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}\\]

CRITICAL: Base all tasks, terminology, and difficulty level on the **Cambridge International Examination A/AS-level** and **AQA Computer Science** style.

Execute the provided question format specifications with absolute precision.`;
}


function createSectionPrompt(section: string, config: ExamConfig & { count: number }): string {
  const examConfig = {
    ...config,
    currentSection: section,
    questionsNeeded: config.count,
    currentTopics: config.topics
  };
  
  const basePrompt = createExamPrompt(examConfig);
  return `${basePrompt}

Generate ${config.count} questions specifically for the ${section} section.`;
}

function getSectionSpecificRequirements(section: string, examType: string): string {
  const requirements: Record<string, Record<string, string>> = {
    'IELTS': {
      'Reading': '- Include passage comprehension questions\n- Vary question types (multiple choice, gap fill, etc.)',
      'Writing': '- Provide clear task descriptions\n- Include word count requirements',
      'Listening': '- Structure questions following the 4-section format\n- Include audio script references',
      'Speaking': '- Create detailed cue cards\n- Include follow-up discussion topics'
    },
    'SAT': {
      'Math': '- Include both calculator and no-calculator questions\n- Cover various math concepts',
      'Reading': '- Use evidence-based questions\n- Include complex passages',
      'Writing': '- Focus on grammar and expression\n- Include rhetorical skills questions'
    }
    
  };

  return requirements[examType]?.[section] || 
    '- Maintain consistent difficulty level\n- Include clear marking criteria';
}

function isTopicValidForSection(topic: string, section: string): boolean {
  
  return true; 
}

function balanceQuestionDifficulty(
  questions: Question[], 
  distribution: ExamConfig['difficultyDistribution']
) {
  if (!distribution) return;

  const total = questions.length;
  const targetCounts = {
    easy: Math.round((distribution.easy / 100) * total),
    medium: Math.round((distribution.medium / 100) * total),
    hard: Math.round((distribution.hard / 100) * total)
  };

  
  const currentCounts = questions.reduce((acc, q) => {
    acc[q.difficulty as keyof typeof acc] = (acc[q.difficulty as keyof typeof acc] || 0) + 1;
    return acc;
  }, { easy: 0, medium: 0, hard: 0 });

  
  for (const difficulty of ['easy', 'medium', 'hard'] as const) {
    while (currentCounts[difficulty] > targetCounts[difficulty]) {
      const questionToAdjust = questions.find(q => q.difficulty === difficulty);
      if (questionToAdjust) {
        const newDifficulty = findNextBestDifficulty(currentCounts, targetCounts);
        if (newDifficulty) {
          questionToAdjust.difficulty = newDifficulty;
          currentCounts[difficulty]--;
          currentCounts[newDifficulty]++;
        }
      }
    }
  }
}

function findNextBestDifficulty(
  current: Record<string, number>,
  target: Record<string, number>
): 'easy' | 'medium' | 'hard' | null {
  const differences = Object.entries(target).map(([diff, count]) => ({
    difficulty: diff,
    difference: count - (current[diff] || 0)
  }));

  const bestMatch = differences
    .filter(d => d.difference > 0)
    .sort((a, b) => b.difference - a.difference)[0];

  return bestMatch ? bestMatch.difficulty as 'easy' | 'medium' | 'hard' : null;
}

const getTypeSpecificPrompt = (type: string, subject?: string): string => {
  const basePrompts: Record<string, string> = {
    'Multiple Choice': `
Format requirements:
1. Question Structure:
   - Start with a clear stem that poses a specific problem or question
   - All necessary information must be in the stem
   - MUST end with the following format:
     [question text] Choose the correct answer:
     
     A) [first option]
     B) [second option]
     C) [third option]
     D) [fourth option]

2. Options Format:
   - MUST use this exact format for OPTIONS field: OPTIONS: ["A) option", "B) option", "C) option", "D) option"]
   - Options in TEXT and OPTIONS must match exactly
   - All options must be:
     * Similar in length
     * Grammatically parallel
     * Mutually exclusive
     * Plausible but only one correct
   - Order options logically (e.g., numerical order, chronological)
   - Avoid "All/None of the above"

3. Answer Format:
   - MUST be exactly "A", "B", "C", or "D" (single letter)
   - Correct answer should be randomly distributed
   - Include brief explanation of why correct

4. Solution Format (MANDATORY - must be detailed and step-by-step):
   - Step 1: Identify what the question is asking
   - Step 2: Explain the key concept being tested
   - Step 3: Analyze each option systematically
   - Step 4: Show why the correct answer (e.g., B) is right with detailed reasoning
   - Step 5: Explain why each distractor (A, C, D) is wrong with specific reasons
   - Step 6: Reference specific concepts/principles that support the correct answer
   - The solution must be comprehensive - do NOT just state the answer

Example:
TEXT: What is the time complexity for searching an element in a binary search tree? Choose the correct answer:

A) O(n)
B) O(log n)
C) O(1)
D) O(n²)

OPTIONS: ["A) O(n)", "B) O(log n)", "C) O(1)", "D) O(n²)"]
ANSWER: B
SOLUTION: O(log n) (B) is correct as binary search tree halves the search space in each step. O(n) (A) is for linear search, O(1) (C) is for hash tables, and O(n²) (D) is incorrect as BST operations never require quadratic time.`,

    'Problem Solving': `
Format requirements:
- Start with clear problem statement
- List all given information and constraints
- Break solution into numbered steps (Step 1:, Step 2:, etc.) - MANDATORY
- Show ALL intermediate calculations - do NOT skip any steps
- Explain the mathematical reasoning at each step - WHY each operation is performed
- Show formulas before substitution
- Show substitutions with actual values
- Show all algebraic manipulations
- Highlight key decision points and explain the reasoning
- Include units at each step where applicable
- Add verification steps or checks
- The solution must be detailed enough that a student can follow the complete process

CRITICAL REQUIREMENTS FOR ANSWER FIELD:
- ANSWER field is MANDATORY and MUST be present in every Problem Solving task
- ANSWER must contain the final numerical answer with units
- Examples: "x = 4 cm, width = 4 cm", "6 units", "43.01 to 48.99 thousand dollars", "2.5 meters"
- NEVER omit the ANSWER field - it is REQUIRED for parsing`,

    'Short Answer': `
Format requirements:
1. Question Structure:
   - Focused question requiring specific points
   - Clear scope of expected answer

2. ANSWER Field (MANDATORY - contains the actual answer text):
   - Provide a complete, well-structured short answer response
   - Include all key points that address the question
   - Use appropriate terminology and concepts
   - Should be 50-150 words typically
   - Example: "Photosynthesis is the process by which plants convert light energy into chemical energy stored in glucose. This occurs in chloroplasts where chlorophyll captures sunlight. The process involves two main stages: light-dependent reactions that produce ATP and NADPH, and light-independent reactions (Calvin cycle) that use these products to synthesize glucose from carbon dioxide and water."
   - DO NOT use JSON format - provide actual text answer

3. SOLUTION Field (MANDATORY - detailed step-by-step process):
   - Step 1: Identify what the question is asking for
   - Step 2: List the key concepts that must be included in the answer
   - Step 3: Explain how to structure the response (introduction, main points, conclusion if needed)
   - Step 4: Provide detailed explanation of each key concept that should be covered
   - Step 5: Show how to connect the concepts together logically
   - Step 6: Identify appropriate terminology and technical terms to use
   - Step 7: Explain how to ensure the answer is complete and addresses all parts of the question
   - Must show the complete reasoning process for constructing the answer
   - This is a GUIDE for how to answer, not the answer itself`,

    'Essay': `
Format requirements:
1. Question Structure:
   - Clear writing prompt
   - Specific topic/focus
   - Required word count range
   - List of required elements

2. ANSWER Field (MANDATORY - contains evaluation criteria as JSON):
   - For Essay questions, ANSWER should contain evaluation criteria in JSON format
   - This helps teachers evaluate student responses
   - Format:
   {
     "requiredPoints": [
       {"point": "Main argument/thesis", "weight": 25},
       {"point": "Supporting evidence", "weight": 20},
       {"point": "Analysis/reasoning", "weight": 20},
       {"point": "Structure/organization", "weight": 15},
       {"point": "Writing mechanics", "weight": 10},
       {"point": "Conclusion", "weight": 10}
     ],
     "minWordCount": 300,
     "maxWordCount": 500
   }
   - Note: This is ONLY for Essay type questions

3. SOLUTION Field (MANDATORY - detailed step-by-step guide):
   - Step 1: Analyze the essay prompt and identify key requirements
   - Step 2: Develop a clear thesis statement or main argument
   - Step 3: Plan the essay structure (introduction, body paragraphs, conclusion)
   - Step 4: Identify key points and supporting evidence needed for each section
   - Step 5: Explain how to develop each body paragraph with topic sentences
   - Step 6: Show how to incorporate examples, evidence, and analysis
   - Step 7: Explain how to write a strong conclusion that ties everything together
   - Step 8: List common pitfalls to avoid (logical fallacies, weak arguments, etc.)
   - Step 9: Provide guidance on writing mechanics (transitions, clarity, style)
   - Must be comprehensive enough to guide a student through writing the essay
   - This is a GUIDE for how to approach the essay, not the essay itself`,

    'True/False': `
Format requirements:
- Statement must be unambiguously true or false
- Avoid double negatives
- Focus on single concept per statement
- Include step-by-step detailed explanation for correct answer
- Explain common misconceptions with numbered reasoning steps
- ANSWER must start with "True" or "False" followed by justification
- Ensure no partial truth scenarios`,

    'Fill in the Blank': `
Format requirements:
- Use ___ for each blank (consistent length)
- Context should make answer unambiguous
- Each blank should test specific knowledge
- Provide grammatical hints if appropriate
- List all acceptable variations of answers
- Include unit requirements if applicable
- Specify if exact wording is required
- SOLUTION must provide step-by-step reasoning for each blank`,

    'Matching': `
Format requirements:
- Create two clearly labeled columns
- Minimum 4, maximum 8 pairs
- Each item should have only one correct match
- Group related concepts
- Include clear matching instructions
- Specify if items can be used multiple times
- Format both columns consistently
- SOLUTION must provide step-by-step matching process`,

    'Coding': `
Format requirements:
- Specify programming language
- Provide clear problem description
- List all input/output requirements
- Include example test cases
- Specify time/space complexity requirements
- List any constraints or limitations
- Provide function/method signature
- Include edge cases to handle
- Specify error handling requirements
- SOLUTION must provide step-by-step algorithm development`,

    'Debugging': `
Format requirements:
- Provide code with specific bugs
- Describe expected vs actual behavior
- Include error messages if applicable
- Specify debugging environment
- List required fixes
- Include common debugging steps
- Explain why the bug occurs
- Show corrected code version
- SOLUTION must provide step-by-step debugging process`,

    'Case Study': `
Format requirements:
- Present detailed scenario with context
- Include relevant background information
- Pose specific analysis questions
- Provide necessary data/metrics
- List required analysis frameworks
- Include multiple aspects to consider
- Specify deliverables format
- Add decision points to address
- SOLUTION must provide step-by-step analysis methodology`,

    'Diagram Analysis': `
Format requirements:
- Describe diagram clearly and completely
- List specific elements to identify
- Include measurement/scale information
- Specify required annotations
- List relationships to analyze
- Include step-by-step analysis guide
- Specify required conclusions
- Add interpretation guidelines
- SOLUTION must provide step-by-step diagram interpretation`,

    'Data Analysis': `
Format requirements:
- Provide structured dataset or description
- List specific analysis tasks
- Include required statistical methods
- Specify visualization requirements
- Define success criteria
- Include data cleaning steps
- Specify required insights
- Add interpretation guidelines
- SOLUTION must provide step-by-step data processing methodology`,

    'Theory': `
Format requirements:
- Focus on specific theoretical concept
- Include historical context if relevant
- List key principles to explain
- Require practical applications
- Include supporting evidence
- Address common misconceptions
- Specify required depth of explanation
- Link to related theories
- SOLUTION must provide step-by-step theoretical explanation`,

    'Practical': `
Format requirements:
- List required materials/tools
- Provide step-by-step procedure
- Include safety considerations
- Specify expected outcomes
- List common mistakes to avoid
- Include troubleshooting guide
- Specify success criteria
- Add documentation requirements
- SOLUTION must provide detailed step-by-step practical methodology`
  };

  
  const subjectSpecificPrompts: Record<string, Record<string, string>> = {
    'Mathematics': {
      'Multiple Choice': `
Additional requirements:
- Include numerical calculations
- At least one option should be a common mathematical misconception
- Include units where applicable
- Show intermediate calculation steps in solution`,

      'Problem Solving': `
Additional requirements:
- Include relevant formulas
- Show step-by-step mathematical reasoning
- Include diagram or visual aid when helpful
- Specify units and significant figures`,

      'Short Answer': `
Additional requirements:
- Ask for specific mathematical terms or definitions
- Include numerical examples where applicable
- Require mathematical reasoning explanation`,
    },

    'Computer Science': {
      'Multiple Choice': `
Additional requirements:
- Include code snippets where relevant
- Test understanding of programming concepts
- Include common programming pitfalls as distractors`,

      'Coding': `
Additional requirements:
- Specify programming language
- Include input/output format
- Define time/space complexity requirements
- Add edge cases and test cases`,

      'Debugging': `
Additional requirements:
- Use real programming language syntax
- Include common programming errors
- Specify expected vs actual output
- Test debugging methodology`,

      'Problem Solving': `
Additional requirements:
- Focus on algorithmic thinking
- Include pseudocode where appropriate
- Consider efficiency and optimization
- Break down complex problems`,
    },

    'Physics': {
      'Multiple Choice': `
Additional requirements:
- Include unit conversion challenges
- Use physics formulas and constants
- Include conceptual understanding questions
- Add diagram-based questions`,

      'Problem Solving': `
Additional requirements:
- Include free body diagrams where applicable
- Show vector components
- Use standard physics notation
- Include real-world applications`,
    },

    'Chemistry': {
      'Multiple Choice': `
Additional requirements:
- Include chemical equations
- Use molecular structures
- Test periodic table knowledge
- Include reaction mechanisms`,

      'Problem Solving': `
Additional requirements:
- Balance chemical equations
- Show stoichiometric calculations
- Include molecular drawings
- Use chemical nomenclature`,
    },

    'Biology': {
      'Multiple Choice': `
Additional requirements:
- Include diagram labeling
- Test process sequences
- Use biological terminology
- Include classification questions`,

      'Case Study': `
Additional requirements:
- Use real biological scenarios
- Include experimental data
- Test scientific method understanding
- Incorporate current research`,
    },

    'English': {
      'Essay': `
Additional requirements:
- Include writing prompts
- Specify essay structure
- Define evaluation criteria
- Include example thesis statements`,

      'Short Answer': `
Additional requirements:
- Focus on grammar rules
- Include literary analysis
- Test reading comprehension
- Use proper citation formats`,
    },

    'History': {
      'Essay': `
Additional requirements:
- Include primary source analysis
- Test chronological understanding
- Require historical evidence
- Include historiographical debate`,

      'Case Study': `
Additional requirements:
- Use historical documents
- Include multiple perspectives
- Test cause-and-effect relationships
- Incorporate historical context`,
    }
  };

  let prompt = basePrompts[type] || '';

  if (subject && subjectSpecificPrompts[subject]?.[type]) {
    prompt += '\n\n' + subjectSpecificPrompts[subject][type];
  }

  return prompt;
};

function createTaskPrompt(config: TaskConfig): string {
  const { types, difficulty: { easy, medium, hard }, topics, count, subject } = config;
  
  const tasksPerType = Math.max(1, Math.floor(count / types.length));
  const remainingTasks = count - (tasksPerType * types.length);
  
  const easyCount = Math.round((count * easy) / 100);
  const mediumCount = Math.round((count * medium) / 100);
  const hardCount = Math.max(1, count - easyCount - mediumCount);

  const typeSpecificPrompts = types.map(type => getTypeSpecificPrompt(type, subject)).join('\n\n');

  return `TASK GENERATION REQUEST: Generate exactly ${count} educational tasks for ${topics.join(', ')} following Cambridge International Examination A/AS-level and AQA Computer Science standards.

IMPORTANT: Generate ONLY the tasks in the specified format below. Do NOT include any explanatory text, notes, or comments before or after the tasks.

Task Distribution by Type:
${types.map((type, index) => `- ${type}: ${tasksPerType + (index < remainingTasks ? 1 : 0)} tasks`).join('\n')}

Difficulty Distribution:
- ${easyCount} Easy tasks (foundational concepts)
- ${mediumCount} Medium tasks (applied knowledge)
- ${hardCount} Hard tasks (advanced problem-solving)

MANDATORY FORMAT - Generate each task EXACTLY as shown:
---START TASK---
TYPE: [REQUIRED - exactly one of: ${types.join(', ')}]
DIFFICULTY: [REQUIRED - exactly one of: easy, medium, hard]
TOPIC: [one of: ${topics.join(', ')}]
TEXT: [professionally crafted task description]
${types.includes('Multiple Choice') ? 'OPTIONS: ["A) option1", "B) option2", "C) option3", "D) option4"] (required for Multiple Choice only)' : ''}
ANSWER: [REQUIRED - Final answer ONLY (do NOT include solution steps here):
  - Multiple Choice: single letter A, B, C, or D (e.g., "B")
  - Short Answer: complete text answer addressing the question (e.g., "Photosynthesis is the process by which plants convert light energy into chemical energy stored in glucose molecules through reactions in chloroplasts.")
  - Problem Solving: final numerical answer with units ONLY (e.g., "x = 4 cm", "6 units", "43.01 to 48.99 thousand dollars")
  - True/False: "True" or "False"
  - Essay: evaluation criteria in JSON format ONLY (see Essay type requirements)
  - Other types: concise correct answer
  ⚠️ CRITICAL: 
  - For most types, ANSWER contains the actual answer text/number
  - For Essay type ONLY, ANSWER contains evaluation criteria JSON
  - ANSWER field does NOT contain solution steps or explanations!]
SOLUTION: [REQUIRED - Detailed step-by-step solution process that:
  - Uses numbered steps (Step 1:, Step 2:, Step 3:, etc.) to show the complete solution process
  - Shows ALL intermediate calculations, reasoning, and work - do NOT skip steps
  - Explains WHY each step is taken, not just WHAT is done
  - Demonstrates the methodology to arrive at the answer
  - Shows pedagogical reasoning appropriate for the difficulty level
  - Uses professional mathematical notation: \\( \\) for inline, \\[ \\] for display
  - For Problem Solving: shows all formulas used, substitutions made, and calculations performed
  - For Multiple Choice: explains why the correct answer is right AND why other options are wrong
  - For Short Answer: provides step-by-step guide on how to construct the answer, what concepts to include, and how to structure the response
  - For Essay: provides step-by-step guide on how to approach the essay, structure it, develop arguments, and write effectively
  - MUST be substantially different from the ANSWER field - show the process, not just the result
  - Example format:
    Step 1: [Identify what is given and what needs to be found]
    Step 2: [State the relevant principle/formula/concept]
    Step 3: [Apply the principle with specific values]
    Step 4: [Perform calculations with intermediate results shown]
    Step 5: [Verify the answer and check units]
  ⚠️ CRITICAL: SOLUTION must show the COMPLETE PROCESS - it should be much longer and more detailed than the ANSWER field!]
---END TASK---

${typeSpecificPrompts}

CRITICAL REQUIREMENTS:
1. Generate EXACTLY ${count} tasks - no more, no less
2. Start immediately with ---START TASK--- (no introductory text)
3. End after the last ---END TASK--- (no concluding text)
4. EVERY task MUST include ALL required fields (TYPE, DIFFICULTY, ANSWER, SOLUTION)
5. Follow the exact format specified above
6. Use Cambridge/AQA style terminology and assessment approach

VALIDATION CHECKLIST:
- ✅ Exactly ${count} tasks generated
- ✅ Each task starts with ---START TASK---
- ✅ Each task ends with ---END TASK---
- ✅ TYPE field present and valid
- ✅ DIFFICULTY field present and valid  
- ✅ ANSWER field present and properly formatted
- ✅ SOLUTION field present with step-by-step content
- ✅ No explanatory text outside task format

BEGIN GENERATION NOW:`;
}

function parseQuestions(response: string, config: ExamConfig | TaskConfig): Question[] {
  try {
    const isExam = 'questionsPerSection' in config;
    const delimiter = isExam ? /---START QUESTION---|---END QUESTION---/ : /---START TASK---|---END TASK---/;
    
    // Clean the response - remove any explanatory text before the first task
    const cleanResponse = response.replace(/^[\s\S]*?(?=---START (?:TASK|QUESTION)---)/, '');
    
    const items = cleanResponse.split(delimiter).filter(item => {
      const trimmed = item.trim();
      // Skip empty items or items that don't contain task/question fields
      return trimmed && (
        trimmed.includes('TYPE:') || 
        trimmed.includes('DIFFICULTY:') || 
        trimmed.includes('TEXT:') ||
        trimmed.includes('QUESTION:')
      );
    });
    
    if (items.length === 0) {
      throw new Error('No valid tasks/questions found in response. Response may contain only explanatory text.');
    }
    
    return items.map((content, index) => {
      const fields: Record<string, string> = {};
      const lines = content.split('\n');
      let currentField = '';
      let currentValue: string[] = [];

      for (const line of lines) {
        const match = line.match(/^([A-Z_]+):\s*(.*)$/);
        if (match) {
          if (currentField && currentValue.length > 0) {
            fields[currentField] = currentValue.join('\n').trim();
          }
          currentField = match[1];
          currentValue = [match[2]];
        } else if (currentField && line.trim()) {
          currentValue.push(line.trim());
        }
      }
      if (currentField && currentValue.length > 0) {
        fields[currentField] = currentValue.join('\n').trim();
      }

      if (!isExam) {
        const requiredFields = ['TYPE', 'DIFFICULTY', 'TOPIC', 'TEXT', 'ANSWER', 'SOLUTION'];
        for (const field of requiredFields) {
          if (!fields[field]) {
            console.error(`Missing field ${field} in task ${index + 1}:`, content);
            console.error('Available fields:', Object.keys(fields));
            console.error('Field values:', fields);
            throw new Error(`Missing required field ${field} in task ${index + 1}. Available fields: ${Object.keys(fields).join(', ')}`);
          }
        }

        const normalizedTopics = config.topics.map(t => t.toLowerCase().trim());
        const taskTopic = fields['TOPIC'].toLowerCase().trim();
        if (!normalizedTopics.includes(taskTopic)) {
          const matchingTopic = config.topics.find(t => 
            t.toLowerCase().includes(taskTopic) || taskTopic.includes(t.toLowerCase())
          );
          if (matchingTopic) {
            fields['TOPIC'] = matchingTopic; 
          } else {
            throw new Error(`Invalid topic in task ${index + 1}`);
          }
        }

        return {
          id: `${Date.now()}-${index}`,
          text: fields['TEXT'],
          type: fields['TYPE'],
          topic: fields['TOPIC'],
          difficulty: fields['DIFFICULTY'].toLowerCase(),
          solution: fields['SOLUTION'] || null, // Store SOLUTION as solution (step-by-step solution)
          answer: fields['ANSWER'] || null // Store ANSWER separately (final answer only)
        };
      } else {
        const examType = (config as ExamConfig).type;
        switch (examType) {
          case 'IELTS':
            return {
              id: `${Date.now()}-${index}`,
              text: fields['QUESTION'] || '',
              type: fields['SECTION'] || '',
              topic: fields['SKILL'] || '',
              difficulty: fields['BAND_RANGE'] ? `Band ${fields['BAND_RANGE']}` : 'medium',
              solution: fields['ANSWER'] || null
            };

          case 'SAT':
            return {
              id: `${Date.now()}-${index}`,
              text: fields['QUESTION'] || '',
              type: fields['SECTION'] || '',
              topic: fields['SKILL'] || '',
              difficulty: fields['DIFFICULTY'] || 'medium',
              solution: fields['solution'] || null,
              answers: fields['OPTIONS'] ? JSON.parse(fields['OPTIONS']) : null
            };

          case 'CIE':
            return {
              id: `${Date.now()}-${index}`,
              text: fields['QUESTION'] || '',
              type: fields['PAPER'] || '',
              topic: fields['TOPIC'] || '',
              difficulty: `${fields['MARKS']} marks`,
              solution: fields['MARK_SCHEME'] || null
            };

          case 'UNT':
            return {
              id: `${Date.now()}-${index}`,
              text: fields['QUESTION_RU'] || '',
              type: fields['SUBJECT'] || '',
              topic: fields['TOPIC'] || '',
              difficulty: fields['COMPLEXITY'] ? `Level ${fields['COMPLEXITY']}` : 'medium',
              solution: fields['solution'] || null,
              answers: fields['OPTIONS'] ? JSON.parse(fields['OPTIONS']) : null
            };

          default:
            return {
              id: `${Date.now()}-${index}`,
              text: fields['QUESTION'] || '',
              type: fields['SECTION'] || '',
              topic: fields['TOPIC'] || '',
              difficulty: fields['DIFFICULTY'] || 'medium',
              solution: fields['ANSWER'] || null
            };
        }
      }
    });
  } catch (error) {
    console.error('Error parsing questions:', error);
    console.debug('Full response:', response);
    throw error;
  }
}

/**
 * Step 1: Generate a comprehensive task generation plan
 * This creates a structured plan with parameters for each task
 */
function createTaskPlanPrompt(config: TaskConfig): string {
  const { types, difficulty: { easy, medium, hard }, topics, count, subject } = config;
  
  const tasksPerType = Math.max(1, Math.floor(count / types.length));
  const remainingTasks = count - (tasksPerType * types.length);
  
  const easyCount = Math.round((count * easy) / 100);
  const mediumCount = Math.round((count * medium) / 100);
  const hardCount = Math.max(1, count - easyCount - mediumCount);

  return `TASK GENERATION PLAN REQUEST: Create a comprehensive, strategic plan for generating exactly ${count} high-quality educational tasks for ${subject} covering topics: ${topics.join(', ')}.

CRITICAL INSTRUCTION: Base all planning on **Cambridge International Examination A/AS-level** and **AQA Computer Science** standards.

REQUIREMENTS:
- Generate exactly ${count} task plans
- Distribute across types: ${types.map((type, index) => `${type} (${tasksPerType + (index < remainingTasks ? 1 : 0)} tasks)`).join(', ')}
- Difficulty distribution: ${easyCount} Easy, ${mediumCount} Medium, ${hardCount} Hard
- Ensure comprehensive topic coverage across all ${topics.length} topics
- Each task plan must be unique and pedagogically valuable

MANDATORY FORMAT - Generate each task plan EXACTLY as shown:
---START PLAN---
TASK_NUMBER: [1-${count}]
TYPE: [exactly one of: ${types.join(', ')}]
DIFFICULTY: [exactly one of: easy, medium, hard]
TOPIC: [one of: ${topics.join(', ')}]
FOCUS_AREA: [specific sub-topic or concept within the topic]
LEARNING_OBJECTIVE: [clear learning goal for this task]
KEY_CONCEPTS: [comma-separated list of 2-4 key concepts to assess]
ESTIMATED_COMPLEXITY: [brief description of why this difficulty level]
---END PLAN---

PLANNING STRATEGY:
1. Ensure balanced topic coverage - distribute tasks across all topics
2. Vary focus areas within each topic to avoid repetition
3. Align learning objectives with Cambridge/AQA standards
4. Ensure difficulty progression makes pedagogical sense
5. Create diverse task types that complement each other
6. Consider prerequisite knowledge and skill progression

QUALITY STANDARDS:
- Each task plan should target a specific learning outcome
- Focus areas should be specific, not generic
- Key concepts should be clearly defined and assessable
- Difficulty should be justified by complexity description
- Avoid duplicate or overly similar task plans

BEGIN PLANNING NOW:`;
}

/**
 * Parse the task generation plan from AI response
 */
function parseTaskPlan(response: string, config: TaskConfig): TaskPlanItem[] {
  try {
    const delimiter = /---START PLAN---|---END PLAN---/;
    const cleanResponse = response.replace(/^[\s\S]*?(?=---START PLAN---)/, '');
    
    const items = cleanResponse.split(delimiter).filter(item => {
      const trimmed = item.trim();
      return trimmed && (
        trimmed.includes('TASK_NUMBER:') || 
        trimmed.includes('TYPE:') || 
        trimmed.includes('DIFFICULTY:')
      );
    });
    
    if (items.length === 0) {
      throw new Error('No valid task plans found in response');
    }
    
    return items.map((content) => {
      const fields: Record<string, string> = {};
      const lines = content.split('\n');
      let currentField = '';
      let currentValue: string[] = [];

      for (const line of lines) {
        const match = line.match(/^([A-Z_]+):\s*(.*)$/);
        if (match) {
          if (currentField && currentValue.length > 0) {
            fields[currentField] = currentValue.join('\n').trim();
          }
          currentField = match[1];
          currentValue = [match[2]];
        } else if (currentField && line.trim()) {
          currentValue.push(line.trim());
        }
      }
      if (currentField && currentValue.length > 0) {
        fields[currentField] = currentValue.join('\n').trim();
      }

      const requiredFields = ['TASK_NUMBER', 'TYPE', 'DIFFICULTY', 'TOPIC', 'FOCUS_AREA', 'LEARNING_OBJECTIVE', 'KEY_CONCEPTS'];
      for (const field of requiredFields) {
        if (!fields[field]) {
          throw new Error(`Missing required field ${field} in task plan`);
        }
      }

      return {
        taskNumber: parseInt(fields['TASK_NUMBER'], 10),
        type: fields['TYPE'],
        difficulty: fields['DIFFICULTY'].toLowerCase() as 'easy' | 'medium' | 'hard',
        topic: fields['TOPIC'],
        focusArea: fields['FOCUS_AREA'],
        learningObjective: fields['LEARNING_OBJECTIVE'],
        keyConcepts: fields['KEY_CONCEPTS'].split(',').map(c => c.trim()),
        estimatedComplexity: fields['ESTIMATED_COMPLEXITY'] || ''
      };
    }).sort((a, b) => a.taskNumber - b.taskNumber);
  } catch (error) {
    console.error('Error parsing task plan:', error);
    console.debug('Full response:', response);
    throw error;
  }
}

/**
 * Step 2: Generate a single task based on a task plan item
 */
function createIndividualTaskPrompt(planItem: TaskPlanItem, config: TaskConfig): string {
  const { subject } = config;
  const typeSpecificPrompt = getTypeSpecificPrompt(planItem.type, subject);

  return `TASK GENERATION: Create a single, high-quality educational task based on the following detailed plan.

TASK PLAN:
- Task Number: ${planItem.taskNumber}
- Type: ${planItem.type}
- Difficulty: ${planItem.difficulty}
- Topic: ${planItem.topic}
- Focus Area: ${planItem.focusArea}
- Learning Objective: ${planItem.learningObjective}
- Key Concepts: ${planItem.keyConcepts.join(', ')}
- Estimated Complexity: ${planItem.estimatedComplexity}

CRITICAL INSTRUCTION: Base all content, terminology, and difficulty level on **Cambridge International Examination A/AS-level** and **AQA Computer Science** standards.

MANDATORY FORMAT - Generate the task EXACTLY as shown:
---START TASK---
TYPE: ${planItem.type}
DIFFICULTY: ${planItem.difficulty}
TOPIC: ${planItem.topic}
TEXT: [professionally crafted task description that:
  - Directly addresses the focus area: "${planItem.focusArea}"
  - Assesses the learning objective: "${planItem.learningObjective}"
  - Tests key concepts: ${planItem.keyConcepts.join(', ')}
  - Matches the ${planItem.difficulty} difficulty level
  - Uses Cambridge/AQA style terminology and approach]
${planItem.type === 'Multiple Choice' ? 'OPTIONS: ["A) option1", "B) option2", "C) option3", "D) option4"]' : ''}
ANSWER: [REQUIRED - Final answer ONLY (do NOT include solution steps here):
  - Multiple Choice: single letter A, B, C, or D (e.g., "B")
  - Short Answer: complete text answer addressing the question (e.g., "Photosynthesis is the process by which plants convert light energy into chemical energy stored in glucose molecules through reactions in chloroplasts.")
  - Problem Solving: final numerical answer with units ONLY (e.g., "x = 4 cm", "6 units", "43.01 to 48.99 thousand dollars")
  - True/False: "True" or "False"
  - Essay: evaluation criteria in JSON format ONLY (see Essay type requirements)
  - Other types: concise correct answer
  ⚠️ CRITICAL: 
  - For most types, ANSWER contains the actual answer text/number
  - For Essay type ONLY, ANSWER contains evaluation criteria JSON
  - ANSWER field does NOT contain solution steps or explanations!]
SOLUTION: [REQUIRED - Detailed step-by-step solution process that:
  - Uses numbered steps (Step 1:, Step 2:, Step 3:, etc.) to show the complete solution process
  - Shows ALL intermediate calculations, reasoning, and work - do NOT skip steps
  - Explains WHY each step is taken, not just WHAT is done
  - Demonstrates the methodology to arrive at the answer
  - Explains each key concept: ${planItem.keyConcepts.join(', ')}
  - Shows pedagogical reasoning appropriate for ${planItem.difficulty} level
  - Uses professional mathematical notation: \\( \\) for inline, \\[ \\] for display
  - For Problem Solving: shows all formulas used, substitutions made, and calculations performed
  - For Multiple Choice: explains why the correct answer is right AND why other options are wrong
  - For Short Answer: provides step-by-step guide on how to construct the answer, what concepts to include, and how to structure the response
  - For Essay: provides step-by-step guide on how to approach the essay, structure it, develop arguments, and write effectively
  - MUST be substantially different from the ANSWER field - show the process, not just the result
  - Example format:
    Step 1: [Identify what is given and what needs to be found]
    Step 2: [State the relevant principle/formula/concept]
    Step 3: [Apply the principle with specific values]
    Step 4: [Perform calculations with intermediate results shown]
    Step 5: [Verify the answer and check units]
  ⚠️ CRITICAL: SOLUTION must show the COMPLETE PROCESS - it should be much longer and more detailed than the ANSWER field!]
---END TASK---

${typeSpecificPrompt}

QUALITY REQUIREMENTS:
1. The task must directly align with the specified focus area and learning objective
2. All key concepts must be clearly assessed in the task
3. Difficulty level must be accurately reflected in task complexity
4. Use professional LaTeX mathematical notation: \\( \\) for inline, \\[ \\] for display
5. Ensure the task is pedagogically sound and follows Cambridge/AQA standards
6. The solution must be comprehensive and educational
7. Avoid generic or vague formulations - be specific and precise

BEGIN TASK GENERATION NOW:`;
}

/**
 * Generate a single task based on a plan item
 */
async function generateIndividualTask(
  planItem: TaskPlanItem, 
  config: TaskConfig,
  onProgress?: (step: 'planning' | 'generating', current: number, total: number, plan?: TaskGenerationPlan) => void,
  plan?: TaskGenerationPlan
): Promise<Question> {
  const prompt = createIndividualTaskPrompt(planItem, config);
  
    const completion = await throttledCompletion([
      { 
        role: "system", 
        content: `You are a professional educational task generator specializing in Cambridge International Examination A/AS-level and AQA Computer Science standards. 

CRITICAL INSTRUCTIONS: 
1) Generate ONLY the task in the exact format specified - NO explanatory text, notes, or comments before or after.
2) Start immediately with ---START TASK--- and end after ---END TASK---.
3) Include ALL required fields (TYPE, DIFFICULTY, ANSWER, SOLUTION) in the task.
4) The ANSWER field must contain ONLY the final answer/result - NO solution steps or explanations.
5) The SOLUTION field must contain a DETAILED, STEP-BY-STEP process showing HOW to arrive at the answer:
   - Use numbered steps (Step 1:, Step 2:, etc.)
   - Show ALL intermediate work, calculations, and reasoning
   - Explain WHY each step is taken
   - The SOLUTION must be substantially longer and more detailed than the ANSWER
   - DO NOT simply repeat the answer in the solution - show the complete process
6) Ensure the task directly addresses the provided focus area and learning objective.
7) Make the task specific, pedagogically valuable, and aligned with the difficulty level.
8) The SOLUTION and ANSWER fields serve different purposes:
   - ANSWER = Final result only (e.g., "B", "42 cm", "True")
   - SOLUTION = Complete step-by-step process showing how to get that result` 
      },
      { role: "user", content: prompt }
    ]);
    
    if (!completion.choices[0]?.message?.content) {
    throw new Error('No content generated for task');
    }

  const tasks = parseQuestions(completion.choices[0].message.content, config);
  
  if (tasks.length === 0) {
    throw new Error(`Failed to parse task ${planItem.taskNumber}`);
  }

  if (onProgress && plan) {
    onProgress('generating', planItem.taskNumber, config.count, plan);
  }

  return tasks[0];
}

/**
 * Main function: Generate tasks using two-step approach
 * Step 1: Create a comprehensive plan
 * Step 2: Generate each task individually based on the plan
 */
export const generateTasks = async (
  config: TaskConfig,
  onProgress?: (step: 'planning' | 'generating', current: number, total: number, plan?: TaskGenerationPlan) => void
): Promise<Question[]> => {
  return handleOpenAIRequest(async () => {
    // Step 1: Generate task plan
    if (onProgress) {
      onProgress('planning', 0, 1);
    }

    const planPrompt = createTaskPlanPrompt(config);
    const planCompletion = await throttledCompletion([
      { 
        role: "system", 
        content: `You are an expert educational content planner specializing in Cambridge International Examination A/AS-level and AQA Computer Science standards. Your role is to create comprehensive, strategic plans for task generation that ensure pedagogical quality, balanced coverage, and appropriate difficulty progression.` 
      },
      { role: "user", content: planPrompt }
    ]);
    
    if (!planCompletion.choices[0]?.message?.content) {
      throw new Error('No task plan generated');
    }

    const planItems = parseTaskPlan(planCompletion.choices[0].message.content, config);
    
    if (planItems.length !== config.count) {
      console.warn(`Expected ${config.count} task plans, got ${planItems.length}. Proceeding with available plans.`);
    }

    const plan: TaskGenerationPlan = {
      tasks: planItems,
      overallStrategy: `Generate ${config.count} tasks covering ${config.topics.join(', ')} with balanced difficulty distribution`,
      topicCoverage: planItems.reduce((acc, item) => {
        acc[item.topic] = (acc[item.topic] || 0) + 1;
        return acc;
      }, {} as Record<string, number>),
      difficultyDistribution: {
        easy: planItems.filter(t => t.difficulty === 'easy').length,
        medium: planItems.filter(t => t.difficulty === 'medium').length,
        hard: planItems.filter(t => t.difficulty === 'hard').length
      }
    };

    if (onProgress) {
      onProgress('planning', 1, 1, plan);
    }

    // Step 2: Generate each task individually
    const questions: Question[] = [];
    
    for (const planItem of planItems) {
      try {
        const task = await generateIndividualTask(planItem, config, onProgress, plan);
        questions.push({
          ...task,
          id: `${Date.now()}-${planItem.taskNumber}`
        });
      } catch (error) {
        console.error(`Error generating task ${planItem.taskNumber}:`, error);
        // Continue with other tasks even if one fails
        throw new Error(`Failed to generate task ${planItem.taskNumber}: ${error instanceof Error ? error.message : 'Unknown error'}`);
      }
    }

    return questions;
  }, 'task generation');
};
