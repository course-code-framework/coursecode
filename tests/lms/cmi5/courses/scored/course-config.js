// Test course for the real-LMS cmi5 tests: content, a practice question, a lab
// that lowers the course score, and a five-question exam (20% each) at the end.
export const courseConfig = {
    metadata: {
        title: 'cmi5 Real LMS Scored',
        identifier: 'urn:coursecode:test:cmi5-scored',
        description: 'Scored test course',
        version: '1.0.0',
        language: 'en'
    },
    layout: 'traditional',
    scoring: { type: 'average', sources: ['assessment:exam', 'objective:lab'] },
    objectives: [
        { id: 'lab', description: 'Lab exercise', initialCompletion: 'incomplete', initialSuccess: 'unknown' }
    ],
    completion: { promptForRating: true, promptForComments: true },
    structure: [
        { type: 'slide', id: 'welcome', component: '@slides/welcome.js', title: 'Welcome', engagement: { required: false } },
        { type: 'slide', id: 'practice', component: '@slides/practice.js', title: 'Practice', engagement: { required: false } },
        { type: 'slide', id: 'lab', component: '@slides/lab.js', title: 'Lab', engagement: { required: false } },
        { type: 'assessment', id: 'exam', component: '@slides/exam.js', title: 'Exam', engagement: { required: false } }
    ]
};
