// Test course without an assessment: reading the last slide completes it.
export const courseConfig = {
    metadata: {
        title: 'cmi5 Real LMS Simple',
        identifier: 'urn:coursecode:test:cmi5-simple',
        description: 'Test course without an assessment',
        version: '1.0.0',
        language: 'en'
    },
    layout: 'traditional',
    structure: ['one', 'two', 'three'].map(id => ({
        type: 'slide', id, component: `@slides/${id}.js`, title: `Slide ${id}`, engagement: { required: false }
    }))
};
