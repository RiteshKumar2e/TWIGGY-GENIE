/**
 * Who walks out of the house to take the order on the tracking map.
 *
 * "auto" looks the customer's first name up in a short list of common names. A name that is not on
 * either list (or is used by both) gets a neutral figure instead of a guess, and the customer can
 * always pick the figure themselves; that choice is kept on this device only.
 */
export type ReceiverKind = 'man' | 'woman' | 'neutral';
export type ReceiverChoice = 'auto' | 'man' | 'woman';

const MALE = new Set(
  `aarav aaditya aakash aaryan abhay abhijeet abhijit abhinav abhishek aditya ajay ajit akash akhil akshay alok aman amar amit amitabh amol anand anil animesh ankit ankur anoop anshul anuj anurag arjun arnav arun arvind ashish ashok ashutosh atul ayaan ayush balaji bharat bhavesh brijesh chandan chetan chirag darshan deepak dev devendra dhananjay dharmendra dhruv dinesh gaurav girish gopal govind harish harsh harshit hemant hitesh imran irfan ishaan jagdish jai jatin jay jayesh jitendra kabir kailash kamal karan karthik kartik kishore krishna kunal lakshman lalit madhav mahesh manish manoj mayank mehul mihir mohan mohit mukesh murali nadeem naveen navin nikhil nilesh nitin om omkar pankaj paras parth pawan piyush pradeep prakash pranav prashant prateek pratik praveen prem puneet rahul raj rajat rajeev rajendra rajesh rajiv rakesh ram ramesh ranjit ravi rishabh ritesh rohan rohit sachin sahil sameer sandeep sanjay sanjeev santosh sarthak satish saurabh shankar shantanu sharad shashank shivam shivansh shubham siddharth sourav subhash sudhir sujit sumit sunil suraj suresh sushil tarun tushar uday umesh vaibhav varun vedant vijay vikas vikram vinay vinod vipin vishal vivek yash yogesh yuvraj zaid zubair adam alex andrew ben brian charles chris daniel david edward george jack james john joseph kevin mark matthew michael mike paul peter richard robert ryan sam samuel steve thomas tom william`.split(/\s+/),
);

const FEMALE = new Set(
  `aadhya aanya aarti aarya aditi aishwarya akanksha ananya anita anjali ankita anu anupama anushka aparna archana arpita asha ashwini avni bhavana bhavna chhavi deepa deepika devika diksha disha divya gauri geeta geetika harini isha ishita jaya jyoti kajal kalpana kamala kanchan kavita kavya khushi kiran komal kriti lakshmi lata madhuri mahima manisha mansi meena meenakshi megha mehak monika nandini neelam neha nidhi nikita nisha pallavi pooja poonam prachi pragya preeti priya priyanka radha radhika rani rashmi rekha renu richa riddhi ritu riya roshni ruchi sakshi saloni sangeeta sanjana sapna sarita seema shalini shikha shilpa shivani shraddha shreya shruti simran sneha sonal sonam sonia sudha suman sunita supriya swati tanvi tanya trisha uma urvashi vandana varsha vidya vrinda yamini zara zoya alice anna emily emma grace hannah jessica julia laura lily mary olivia rachel sarah sophia susan`.split(/\s+/),
);

export function receiverFromName(name: string | null | undefined): ReceiverKind {
  const first = (name ?? '').trim().split(/\s+/)[0]?.toLowerCase().replace(/[^a-z]/g, '') ?? '';
  if (!first) return 'neutral';
  const m = MALE.has(first);
  const f = FEMALE.has(first);
  if (m && !f) return 'man';
  if (f && !m) return 'woman';
  return 'neutral';
}

const KEY = 'twiggy:map:receiver';
export function loadReceiverChoice(): ReceiverChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'man' || v === 'woman' ? v : 'auto';
  } catch {
    return 'auto';
  }
}
export function saveReceiverChoice(c: ReceiverChoice) {
  try {
    if (c === 'auto') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, c);
  } catch {
    /* storage blocked: the choice lasts for this page only */
  }
}

export const resolveReceiver = (choice: ReceiverChoice, name: string | null | undefined): ReceiverKind =>
  choice === 'auto' ? receiverFromName(name) : choice;
