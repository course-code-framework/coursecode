/** Course for the real-LMS tests (tests/lms). build-course.js builds every variant: exam, exam-last, no-assessment. */
const variant = 'exam';
const withExam = variant !== 'no-assessment';

export const courseConfig = {
    metadata: {
        title: withExam ? 'LMS Test Course' : 'LMS Test Course Without Assessment',
        description: 'Checks what a real LMS records',
        version: '1.0.0',
        language: 'en'
    },
    layout: 'article',
    objectives: withExam
        ? [{ id: 'obj-exam', description: 'Pass the exam', initialCompletion: 'incomplete', initialSuccess: 'unknown' }]
        : [],
    ...(withExam && { scoring: { type: 'average', sources: ['assessment:exam'] } }),
    structure: [
        { type: 'slide', id: 'intro', component: '@slides/intro.js', title: 'Introduction', engagement: { required: false } },
        { type: 'slide', id: 'practice', component: '@slides/practice.js', title: 'Practice', engagement: { required: false } },
        { type: 'slide', id: 'notes', component: '@slides/notes.js', title: 'Notes', engagement: { required: false } },
        ...(withExam
            ? [{ type: 'assessment', id: 'exam', component: '@slides/exam.js', title: 'Exam', engagement: { required: false } }]
            : []),
        ...(variant !== 'exam-last'
            ? [{ type: 'slide', id: 'finish', component: '@slides/finish.js', title: 'Finish', engagement: { required: false } }]
            : [])
    ],
    navigation: { sidebar: { enabled: true } },
    completion: { promptForComments: true, promptForRating: true }
};
